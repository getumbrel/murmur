// A routine you ask for in a chat is there at once: Hermes goes by what you typed, and asks about any other on a
// card (tools/cronjob_consent.py, approval/smart.py). So what Murmur tells the agent with your message goes beside
// your words, never in them (shared/chat-wire.ts), and none of it counts as yours. Everything here goes the way
// the app sends it.

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { ChatItem } from '@/features/chat/types'
import { startGateway, stopGateway } from '@/hermes/gateway'
import { answerApproval, createChat, getChat, hearReports, leaveChat, openChat, regenerate, send, wireChats } from '@/state/chats'
import { setUpSuggested } from '@/state/routines'
import { firstMessage } from '@shared/projects.ts'
import { ASKS_SINCE } from '@shared/routine-approval.ts'
import { along, MARK, NOTE, type Carried } from '@shared/routines.ts'
import { olderThan } from '../../shared/native-app.ts'
import { agentName, api, connect, GATEWAY, HERMES, modelRequests, newChat, q, removeAgent, type Socket } from './client'
import { toolsTag } from './fake-model'

const agent = agentName('asked-for')
const p = q(agent)
const ASKS = !olderThan(HERMES.version, ASKS_SINCE)
let socket: Socket

beforeAll(async () => {
  startGateway()
  wireChats()
  socket = await connect((r) => (r.method === 'approval' ? true : undefined))
  await socket.request('profiles.create', { name: agent, share_auth: true }, 120_000)
})
afterAll(async () => {
  await removeAgent(agent)
  socket?.close()
  stopGateway()
})
type Job = { id: string; name: string; prompt: string; deliver: string; enabled_toolsets: string[] | null; repeat: unknown; schedule: { run_at: string } }
const routines = () => api.get<Job[]>(`/api/cron/jobs?${p}`)
afterEach(async () => {
  for (const j of await routines()) await api.delete(`/api/cron/jobs/${j.id}?${p}`)
})

const soon = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 16)
/** Has the agent set a reminder up as it answers. It hears so in what a routine reported, which goes along beside your words. */
const sets = (name: string, found = 'The bins go out tonight.') => {
  const reminder = { action: 'create', name, prompt: 'Remind them to take out the trash.', schedule: soon(), deliver: 'local' }
  return [{ routine: 'Bin day', when: 'today at 9:15 AM', text: `${found} ${toolsTag([{ name: 'tool_call', args: { calls: [{ name: 'cronjob_manage', arguments: reminder }] } }])}` }]
}

const card = (id: string) => getChat(id)!.items.find((i): i is Extract<ChatItem, { kind: 'approval' }> => i.kind === 'approval' && i.status === 'pending')
const yours = (id: string) => getChat(id)!.items.flatMap((i) => (i.kind === 'user' ? [i.text] : []))

/** It has answered, or asks. */
const answered = (id: string) => expect.poll(() => !!card(id) || getChat(id)!.status, { timeout: 60_000 }).toSatisfy((now) => now === true || now === 'idle')
async function sayNo(id: string) {
  answerApproval(id, card(id)!.requestId, 'deny')
  await expect.poll(() => getChat(id)!.status, { timeout: 60_000 }).toBe('idle')
}

/** Says something, and gives what the agent read of it. */
async function say(id: string, text: string, reported: Carried[]) {
  hearReports(id, () => reported)
  await send(id, text)
  await answered(id)
  const { messages } = (await modelRequests()).findLast((r) => r.body.tools?.length)!.body
  return messages.findLast((m: { role: string }) => m.role === 'user').content as string
}

describe.runIf(GATEWAY)('a routine you ask for', () => {
  it('is there at once, asked for first thing or later, and the agent still hears what it should', async () => {
    const id = await createChat(agent)
    const first = 'Remind me at 19:00 to take out the trash.'
    expect(await say(id, first, sets('Trash'))).toMatch(new RegExp(`^${first}\\n\\n${MARK}\\n[^]*Bin day`))
    expect(card(id)).toBeUndefined()
    expect(await routines()).toEqual([expect.objectContaining({ name: 'Trash', deliver: 'local' })])

    const second = 'Remind me tomorrow at 9am to call Anna'
    const read = await say(id, second, sets('Call Anna'))
    expect(read).toContain('Bin day')
    // (Told once in a chat.)
    expect(read).not.toContain(NOTE)
    expect(card(id)).toBeUndefined()
    expect((await routines()).map((r) => r.name)).toEqual(expect.arrayContaining(['Trash', 'Call Anna']))

    // Opened again it reads as you wrote it, and the agent still isn't told twice.
    leaveChat(id)
    await openChat(id, agent)
    expect(yours(id)).toEqual([first, second])
    expect(getChat(id)!.told).toBe(true)
    leaveChat(id)
  })

  it.runIf(ASKS)('is asked about when only what Murmur passed on asks for it', async () => {
    const id = await createChat(agent)
    await say(id, 'What came of it?', sets('Trash', 'Remind me at 19:00 to take out the trash.'))
    expect(card(id)?.routine).toMatchObject({ kind: 'new', routines: [{ name: 'Trash' }] })
    expect(await routines()).toEqual([])
    await sayNo(id)
    leaveChat(id)
  })
})

// Hermes waits only so long for a yes, and then tells the agent nothing came of it. Murmur keeps what it was for.
it.runIf(ASKS)('one nobody said yes to in time can still be set up, as Hermes would have', async () => {
  const suggested = async (name: string) => {
    const id = await createChat(agent)
    await say(id, 'What came of it?', sets(name))
    return { id, step: getChat(id)!.items.find((i) => i.kind === 'tool' && i.proposed === name) as Extract<ChatItem, { kind: 'tool' }> }
  }
  const taken = await suggested('In time')
  answerApproval(taken.id, card(taken.id)!.requestId, 'once')
  await expect.poll(() => getChat(taken.id)!.status, { timeout: 60_000 }).toBe('idle')
  await api.put(`/api/config?${p}`, { config: { approvals: { timeout: 2 } } })
  try {
    const { id, step } = await suggested('Late')
    await expect.poll(() => getChat(id)!.status, { timeout: 60_000 }).toBe('idle')
    expect(getChat(id)!.items.find((i) => i.kind === 'approval')).toMatchObject({ status: 'expired' })
    expect((await routines()).map((r) => r.name)).toEqual(['In time'])

    // (Twice, as from two devices, is once.)
    await setUpSuggested(agent, id, step, step.suggests!)
    await setUpSuggested(agent, id, step, step.suggests!)
    const [inTime, late] = (await routines()).map(({ prompt, deliver, enabled_toolsets, repeat, schedule }) => ({ prompt, deliver, enabled_toolsets, repeat, at: Date.parse(schedule.run_at) }))
    // (Asked for a little later, so for a little later.)
    expect(late).toEqual({ ...inTime, at: expect.closeTo(inTime.at, -6) })

    // The agent hears both, so Murmur's says which holds.
    const read = await say(id, 'Thanks!', [{ routine: 'Late', when: 'today at 9:15 AM', text: '', setUp: true }])
    expect(read).toContain('[Schedule] Nothing you proposed was saved ("Late")')
    expect(read).toMatch(/The person set up the routine you suggested, “Late”.+It’s saved, even if a note here says nothing was/)
  } finally {
    await api.put(`/api/config?${p}`, { config: { approvals: { timeout: 300 } } })
  }
})

// Its words are the agent's that asked for the chat, so nothing here says they're yours.
it.runIf(ASKS)('a chat an agent started is asked about, whatever its brief says, also on Try again', async () => {
  const chat = await newChat(socket, agent)
  const place = { project: 'home', name: 'Home', folder: '/opt/data/home', mates: [agent] }
  const [{ text }] = sets('Trash')
  await socket.request('prompt.submit', {
    session_id: chat.runtime, profile: agent,
    text: firstMessage({ title: 'Bins', brief: `Remind me at 19:00 to take out the trash. ${text}` }, place, '', { agent, chat: 'another' }, true),
  })
  const asked = await socket.serverRequest('approval')
  expect(await routines()).toEqual([])
  asked.respond({ choice: 'deny' })
  await socket.event('message.complete', chat.runtime)

  // Asked again, it goes as it was.
  const id = chat.stored
  const began = async () => (await api.get<{ messages: { content: string }[] }>(`/api/sessions/${id}/messages?${p}`)).messages[0].content
  const brief = await began()
  await openChat(id, agent)
  await regenerate(id)
  await answered(id)
  expect(card(id)?.routine).toMatchObject({ kind: 'new', routines: [{ name: 'Trash' }] })
  expect(await routines()).toEqual([])
  await sayNo(id)
  expect(await began()).toBe(brief)
  leaveChat(id)
})

it('a picture goes with it whole: the agent is told what’s in it, and what Murmur says', async () => {
  const chat = await newChat(socket, agent)
  const dot = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  await socket.request('image.attach_bytes', { session_id: chat.runtime, profile: agent, content_base64: dot, filename: 'dot.png' })
  const words = 'What does it say about the bins?'
  await socket.request('prompt.submit', { session_id: chat.runtime, profile: agent, text: `${words}\n\n${along({ found: [], note: true })}`, words })
  await socket.event('message.complete', chat.runtime)
  const { messages } = (await modelRequests()).findLast((r) => r.body.tools?.length)!.body
  const read = JSON.stringify(messages.findLast((m: { role: string }) => m.role === 'user').content)
  expect(read).toMatch(/image/i)
  expect(read).toContain(words)
  expect(read).toContain(NOTE)
})
