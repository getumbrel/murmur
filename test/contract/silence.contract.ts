// An agent with nothing to say ends its turn with a marker ("[SILENT]", "NO_REPLY"), which isn't for anyone to
// read. What Hermes makes of one depends on who was waiting. Where you were, it keeps the marker as the reply,
// and a gateway ends the turn with a warning in its place. Where something else woke the agent (a task that
// finished, another agent), it hides the reply (from 1.0.7, on a gateway). To Murmur all of them say nothing
// (shared/silence.ts): in the chat as it happens, in one opened later, and in what its server tells a phone.

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { QueryClient } from '@tanstack/react-query'
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest'
import { openSocket, type HermesSocket } from '../../server/socket.ts'
import { createWatcher, type Moment } from '../../server/watch.ts'
import { startGateway, stopGateway } from '@/hermes/gateway'
import { createAgent } from '@/state/agents'
import { createChat, getChat, leaveChat, openChat, send, wireChats } from '@/state/chats'
import { createGroup } from '@/state/groups'
import { searchAgent } from '@/state/search'
import { lastLine, visibleText, type RoomEvent } from '@shared/groups.ts'
import { withoutCues } from '@shared/message.ts'
import { chatTag } from '@shared/notes.ts'
import { finalWords, isMarker, withoutSilence } from '@shared/silence.ts'
import { agentName, api, connect, GATEWAY, MURMUR, removeAgent, sleep, turn } from './client'
import { toolsTag } from './fake-model'

let server: HermesSocket
beforeAll(async () => {
  startGateway()
  wireChats()
  await new Promise<void>((open) => {
    server = openSocket({ socketUrl: async () => new URL('/hermes/api/ws', MURMUR.replace(/^http/, 'ws')) }, { onOpen: open })
  })
})
afterAll(() => {
  server?.close()
  stopGateway()
})

/** A watcher like the server's: what it told a phone about a chat, once that many of its turns are over. */
async function listen() {
  const moments: Moment[] = []
  const watch = createWatcher({ call: server.call, get: (path) => api.get(path).catch(() => null), tell: (m) => void moments.push(m) })
  await watch.chats()
  return async (chat: string, turns = 1) => {
    const told = () => moments.filter((m) => ('note' in m ? m.note.tag : m.tag) === chatTag(chat))
    for (const deadline = Date.now() + 60_000; told().length < turns; await sleep(300)) {
      if (Date.now() > deadline) throw new Error(`Not told in time; told: ${JSON.stringify(moments)}`)
      await watch.chats()
    }
    return told().map((m) => (m.kind === 'note' ? m.note.body : m.kind))
  }
}

/** What's in a chat after its first message: the agent's words, as they read, and what else there is. */
const read = (id: string) =>
  getChat(id)!
    .items.slice(1)
    .map((i) => (i.kind === 'assistant' ? withoutCues(i.text) : i.kind))

/** The same in the chat closed and opened again, from what Hermes saved. */
async function reread(id: string, agent = 'default') {
  leaveChat(id)
  await openChat(id, agent)
  const items = read(id)
  leaveChat(id)
  return items
}

describe('a message of yours', () => {
  it.each([
    ['a marker', '[[silent]]', [''], 'ended'],
    ['the other marker', '[[say: NO_REPLY]]', [''], 'ended'],
    ['a step, then a marker', '[[tool: terminal {"command":"echo hi"}]] [[silent]]', ['tool', ''], 'ended'],
    ['words, a step, then a marker', '[[tool: terminal {"command":"echo hi"}]] [[aside: It’s up.]] [[silent]]', ['It’s up.', 'tool', ''], 'It’s up.'],
    ['an answer, then a marker', '[[slow: 30]] [[say: Friday it is.\n\nNO_REPLY]]', ['Friday it is.'], 'Friday it is.'],
    // To Hermes these are markers too, but they're the answer.
    ['an answer that reads like one', '[[say: No reply.]]', ['No reply.'], 'No reply.'],
    ['an answer that ends like one', '[[say: Your parcel’s here.\n\nNo reply.]]', ['Your parcel’s here.\n\nNo reply.'], 'Your parcel’s here.'],
  ])('answered with %s reads the same as it comes, later and on a phone', async (_, answer, words, told) => {
    const heard = await listen()
    const id = await createChat('default')
    await send(id, `Any news? ${answer}`)
    await expect.poll(() => getChat(id)!.status, { timeout: 30_000 }).toBe('idle')
    expect(read(id)).toEqual(words)
    expect(await heard(id)).toEqual([told])
    expect(await reread(id)).toEqual(words)
  })
})

/** What woke the agent has it answer with, then its words and what else it did, and what a phone is told. */
const WOKEN: [string, string, string[], string][] = [
  ['nothing to say', '[[silent]]', [], 'ended'],
  ['a step to take and nothing to say', '[[tool: terminal {"command":"echo hi"}]] [[silent]]', ['tool'], 'ended'],
  ['an answer', '[[say: Good to know.]]', ['Good to know.'], 'Good to know.'],
]
/** A marker that Hermes didn't hide is there, with nothing in it to read. */
const words = (items: string[]) => items.filter(Boolean)

describe('a task that finished', () => {
  it.each(WOKEN)('for which the agent had %s', async (_, answer, items, told) => {
    const heard = await listen()
    const id = await createChat('default')
    // The wake quotes the command, which is what the woken agent goes by.
    const task = { name: 'terminal', args: { command: `sleep 3 # ${answer}`, background: true, notify_on_complete: true } }
    await send(id, `Tell me when it’s done ${toolsTag([task])} [[say: I will.]]`)
    expect(await heard(id, 2)).toEqual(['I will.', told])
    const all = ['tool', 'I will.', 'wake', ...items]
    await expect.poll(() => words(read(id))).toEqual(all)
    expect(words(await reread(id))).toEqual(all)
  })
})

// (It comes in through Hermes's gateway: where the dashboard keeps the chats, a phone isn't told of it either way.)
it.runIf(GATEWAY)('another agent’s message is told only where the agent had something to say', async () => {
  const socket = await connect()
  const make = (name: string) => createAgent({ name: agentName(name), hue: 210, role: '', soul: '' })
  // Agents write to each other in the chat Hermes keeps for each of them, known by its title.
  const main = async (profile: string) =>
    (await socket.request<{ session_id: string }>('session.create', { profile, title: 'Bot Chat', hidden: true, follow_profile_config: true, source: 'desktop' })).session_id
  const [ann, bob] = [await make('ann'), await make('bob')]
  try {
    const [hers, his] = [await main(ann), await main(bob)]
    await turn(socket, his, 'Hello [[say: Hello!]]', bob)
    const all = ['Hello!']
    for (const [, answer, items, told] of WOKEN) {
      const heard = await listen()
      const message = { name: 'message_agent', args: { target: bob, message: `The build is done. ${answer}`, expects_reply: false } }
      await turn(socket, hers, `Tell Bob ${toolsTag([message])}`, ann)
      expect(await heard(his)).toEqual([told])
      all.push('wake', ...items)
      expect(words(await reread(his, bob))).toEqual(all)
    }
  } finally {
    socket.close()
    await removeAgent(ann)
    await removeAgent(bob)
  }
})

it('an agent that had nothing to say in a group isn’t heard there', async () => {
  const socket = await connect()
  const bob = await createAgent({ name: agentName('bob'), hue: 210, role: '', soul: '' })
  const room = await createGroup({ memberIds: ['default', bob] })
  const log = async () => (await socket.request<{ events: RoomEvent[] }>('groups.log', { room_id: room, since_seq: 0, limit: 500 })).events
  /** Asks the main agent there, and gives the group's line on Home once it has answered. */
  const ask = async (text: string) => {
    const over = (events: RoomEvent[]) => events.filter((e) => e.kind === 'turn.settled').length
    const before = over(await log())
    await socket.request('groups.send', { room_id: room, event_id: `ask-${before}`, payload: { text: `@hermes ${text}`, thread_id: 'main' } })
    await expect.poll(async () => over(await log()), { timeout: 60_000 }).toBe(before + 1)
    return lastLine(await log(), [])
  }
  try {
    expect(await ask('Dinner? [[say: At eight.]]')).toBe('Someone: At eight.')
    // As it's written, a reply there is heard on the agent's own copy of the group.
    const { sessions } = await socket.request('session.list', { profile: 'default', title: `Group: ${room}`, include_hidden: true, limit: 5 })
    const copy = await socket.request('session.resume', { session_id: sessions[0].id, profile: 'default', omit_messages: true, source: 'bot_room' })
    expect(await ask('Dessert? [[silent]]')).toMatch(/^You: .*Dessert\?/)
    if (!GATEWAY) return // (There the copy is the dashboard's, which has no part in the group.)
    const words = (type: string) => socket.of(copy.session_id).flatMap((e) => (e.type === type ? [String((e.payload as { text?: string }).text ?? '')] : []))
    const written = words('message.delta').join('')
    expect(written).toBe('[SILENT]')
    expect(visibleText(finalWords(written, words('message.complete').at(-1)!))).toBe('')
  } finally {
    await socket.request('groups.disband', { room_id: room }).catch(() => {})
    socket.close()
    await removeAgent(bob)
  }
})

it('a search finds what was said, and never a marker', async () => {
  const eve = { id: await createAgent({ name: agentName('eve'), hue: 210, role: '', soul: '' }), name: 'Eve', role: '', isDefault: false, hue: 210 }
  try {
    const id = await createChat(eve.id)
    await send(id, 'Any news? [[silent]]')
    await expect.poll(() => getChat(id)!.status, { timeout: 30_000 }).toBe('idle')
    const found = await searchAgent(new QueryClient(), eve, 'silent')
    expect(found.map((r) => [r.from, r.snippet.map((s) => s.text).join('')])).toEqual([['you', 'Any news? [[silent]]']])
  } finally {
    await removeAgent(eve.id)
  }
})

it('goes by the markers Hermes goes by, as the whole reply or its last line', async () => {
  // Asked of Hermes's own gateway/response_filters.
  const replies = [
    '[SILENT]', ' [silent] ', 'SILENT', 'NO_REPLY', 'no reply', '*NO_REPLY*', '.SILENT.', '[静默]', '沉默', '[审核]',
    '[ SILENT ]', '[\u200bSILENT]', '[SILENT', '[SLENT]', '`[SILENT]`', '[URGENT]', '', 'No', 'No reply yet.',
    '[SILENT] No new mail.', 'It answered NO_REPLY to that.', 'Friday it is.\n\nNO_REPLY', 'Friday it is.\n**[SILENT]**\n',
    'Friday it is.\n[SILENT] and that’s all.', 'An agent says:\n\n```\n[SILENT]\n```',
  ]
  const script =
    'import json,sys\nfrom gateway.response_filters import is_intentional_silence_response as silent, strip_trailing_silence_marker as strip\n' +
    'print(json.dumps([[silent(r), strip(r)] for r in json.loads(sys.argv[1])]))'
  const { stdout } = await promisify(execFile)('docker', ['exec', '-w', '/opt/hermes', inject('hermes').container, 'python', '-c', script, JSON.stringify(replies)])
  const hermes: [boolean, string][] = JSON.parse(stdout)
  expect(replies.filter((r) => isMarker(r))).toEqual(replies.filter((_, i) => hermes[i][0]))
  const shortened = replies.flatMap((r, i) => (hermes[i][1] === r ? [] : [[r, hermes[i][1]]]))
  expect(shortened).toHaveLength(2)
  for (const [reply, left] of shortened) expect(withoutSilence(reply)).toBe(left)
})
