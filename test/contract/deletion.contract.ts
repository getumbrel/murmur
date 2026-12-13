// Opening an old link and deleting an agent both start without the page
// that made the chat. Use a second connection for what the person sees.
import { afterAll, beforeAll, expect, it } from 'vitest'
import { startGateway, stopGateway } from '@/hermes/gateway'
import { deleteAgent, rememberHue, toAgent } from '@/state/agents'
import { getChat, leaveChat, openChat } from '@/state/chats'
import { agentName, connect, GATEWAY, newChat, removeAgent, turn, type Socket } from './client'

let socket: Socket
beforeAll(async () => {
  startGateway()
  socket = await connect()
})
afterAll(() => {
  socket?.close()
  stopGateway()
})

it.runIf(GATEWAY)('recognizes a deleted chat when its link is opened on another connection', async () => {
  const { runtime, stored } = await newChat(socket)
  await turn(socket, runtime, 'Briefly [[say: Hello]]')
  await socket.request('session.close', { session_id: runtime })
  await socket.request('session.delete', { session_id: stored, profile: 'default' })
  try {
    const opened = openChat(stored, 'default').catch((error: unknown) => error)
    await expect(opened).resolves.toMatchObject({ code: 4001, reason: 'not_found' })
    expect(getChat(stored)).toBeUndefined()
  } finally {
    leaveChat(stored)
  }
})

it('forgets the agent’s local copies after Hermes confirms removal', async () => {
  const id = agentName('leaving')
  await socket.request('profiles.create', { name: id, share_auth: true })
  let deleted = false
  try {
    rememberHue(id, 63)
    localStorage.setItem(`murmur:draft:${id}:new`, 'Unsent')
    await deleteAgent(toAgent({ name: id, is_default: false }))
    deleted = true
    expect(localStorage.getItem(`murmur:draft:${id}:new`)).toBeNull()
    expect(JSON.parse(localStorage.getItem('murmur:hues') ?? '{}')[id]).toBeUndefined()
  } finally {
    if (!deleted) await removeAgent(id)
  }
})
