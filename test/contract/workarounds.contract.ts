// What Murmur makes up for in Hermes (docs/hermes/workarounds.md). Each test holds Hermes to a gap that
// ours fills, so it fails on the first Hermes without it, and says which entry of that list to follow.
// The rest are beside what they're about: files in a group (groups), a step that needs your OK
// (approvals), a chat waiting on you (questions), hidden thinking (models), the newest chat (agents).

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { olderThan } from '../../shared/native-app.ts'
import { BOT_CHAT } from '@/state/agents'
import { GATEWAY, HERMES, MODEL, MURMUR, agentName, api, connect, fixed, newChat, q, removeAgent, sleep, turn, type Socket } from './client'

let socket: Socket
const agent = agentName('gaps')

beforeAll(async () => {
  socket = await connect()
  await socket.request('profiles.create', { name: agent, share_auth: true }, 120_000)
})
afterAll(async () => {
  await removeAgent(agent)
  socket?.close()
})

type Listed = {
  name: string
  model?: string
  last_session?: { id: string; last_active: number }
  canonical_session?: { id: string }
}
/** The agent, as Hermes lists it. */
async function listed() {
  const { profiles } = await socket.raw<{ profiles: Listed[] }>('profiles.list')
  return profiles.find((p) => p.name === agent)!
}

/** The first of the chat's events since `from` of this type. */
const heard = (type: 'message.delta' | 'message.complete', runtime: string, from: number) =>
  socket.until(`a ${type}`, () => socket.events.slice(from).find((e) => e.type === type && e.session_id === runtime))

// (A Hermes whose dashboard keeps its chats does most of these itself.)
describe.runIf(GATEWAY)('Hermes still', () => {
  it('lists an agent without its model', async () => {
    const { profiles } = await api.get<{ profiles: Listed[] }>('/api/profiles')
    expect(profiles.find((p) => p.name === agent)?.model).toBe('murmur-fake-small')
    expect((await listed()).model, fixed("An agent's model")).toBeFalsy()
  })

  it('lists an agent’s newest chat with the time its last turn began, not when the reply landed', async () => {
    const { runtime, stored } = await newChat(socket, agent)
    await turn(socket, runtime, 'Take your time [[slow: 700]] [[say: one two three four five]]', agent)
    const { sessions } = await api.get<{ sessions: { id: string; last_active: number }[] }>(`/api/sessions?${q(agent)}&limit=5&min_messages=1`)
    const last = (await listed()).last_session!
    expect(last.id).toBe(stored)
    expect(sessions.find((s) => s.id === stored)!.last_active - last.last_active, fixed('When a chat last moved')).toBeGreaterThan(1)
  })

  it('doesn’t say whether an agent’s main chat is pinned', async () => {
    await socket.raw('session.create', { profile: agent, title: BOT_CHAT, source: 'desktop' })
    const main = (await listed()).canonical_session
    expect(main?.id).toBeTruthy()
    expect(main, fixed("The main chat's pin")).not.toHaveProperty('pinned')
  })

  it('won’t set how hard an agent thinks outside a chat of its', async () => {
    const refused = await socket.raw('config.set', { profile: agent, key: 'reasoning', value: 'low', scope: 'global' }).then(() => null, (e) => e)
    expect(refused, fixed('How hard an agent thinks')).toMatchObject({ code: 4001 })
  })

  it('keeps the key of a server that’s been removed', async () => {
    await api.post('/api/mcp/servers', { name: 'gone', url: 'http://127.0.0.1:1/mcp', auth: 'header', bearer_token: 'left-behind', profile: agent })
    await api.delete(`/api/mcp/servers/gone?${q(agent)}`)
    expect(await api.get(`/api/env?${q(agent)}`), fixed("An app's key")).toHaveProperty('MCP_GONE_API_KEY')
  })

  it('lets a Stop go by when the reply hasn’t begun', async () => {
    const ends: unknown[] = []
    // A reply can begin before the Stop gets there: one of three let by is enough.
    for (let i = 0; i < 3; i++) {
      const { runtime } = await newChat(socket, agent)
      const from = socket.events.length
      await socket.request('prompt.submit', { session_id: runtime, text: `Go ${i} [[slow: 300]] [[say: one two three]]`, profile: agent })
      await socket.request('session.interrupt', { session_id: runtime })
      ends.push(((await heard('message.complete', runtime, from)).payload as { status?: string }).status)
    }
    expect(ends, fixed('A Stop as a message goes')).toContain('complete')
  })

  // (Hermes 1.0.0 kept them.)
  it.skipIf(olderThan(HERMES.version, '1.0.1'))('drops the words that were to steer a reply you stop', async () => {
    const { runtime, stored } = await newChat(socket, agent)
    const from = socket.events.length
    await socket.request('prompt.submit', { session_id: runtime, text: 'Shopping [[slow: 900]] [[say: one two three four five six]]', profile: agent })
    await heard('message.delta', runtime, from)
    expect(await socket.request('session.steer', { session_id: runtime, text: 'And bring milk' })).toMatchObject({ status: 'queued' })
    await socket.request('session.interrupt', { session_id: runtime })
    await heard('message.complete', runtime, from)
    await sleep(2000)
    const { messages } = await api.get<{ messages: { content?: string }[] }>(`/api/sessions/${stored}/messages?${q(agent)}`)
    expect(messages[0].content).toContain('Shopping')
    expect(JSON.stringify(messages), fixed('Words a Stop drops')).not.toContain('And bring milk')
  })
})

describe.skipIf(GATEWAY)('A Hermes whose dashboard keeps its chats still', () => {
  it('drops a model picked while it’s getting a new chat’s agent ready', async () => {
    const { provider } = await api.get<{ provider: string }>('/api/model/info')
    const on: (string | undefined)[] = []
    // It starts on the agent a moment after it makes the chat, and takes a pick from before then, or once the agent is ready.
    for (const ms of [40, 50, 60, 70, 80, 100, 120]) {
      const { runtime } = await newChat(socket, agent)
      await sleep(ms)
      const set = { session_id: runtime, key: 'model', value: `murmur-fake-large --provider ${provider} --session` }
      expect(await socket.request('config.set', set)).toMatchObject({ value: 'murmur-fake-large', confirm_required: false })
      // What ours waits on: it answers once the agent is ready, which is said before it does.
      expect(await socket.request('process.list', { session_id: runtime })).toEqual({ processes: [] })
      await socket.event('session.info', runtime)
      on.push((socket.of(runtime).filter((e) => e.type === 'session.info').at(-1)!.payload as { model?: string }).model)
    }
    expect(on, fixed('A model for a new chat')).toContain('murmur-fake-small')
  })
})

describe('Any Hermes still', () => {
  // One with no chats: where the dashboard keeps them, a chat connected to an app would keep the sign-in going.
  const agent = agentName('signs-in')
  afterAll(() => removeAgent(agent))

  it('ends a sign-in that’s open when it checks another app', async () => {
    const at = MODEL.forHermes.replace(/\/v1$/, '')
    await socket.request('profiles.create', { name: agent, share_auth: true }, 120_000)
    await api.post('/api/mcp/servers', { name: 'signed-in', url: `${at}/signin/mcp`, profile: agent })
    await api.post('/api/mcp/servers', { name: 'other', url: `${at}/mcp/cards`, profile: agent })
    const oauth = { redirect_uri: `${MURMUR}/hermes/api/mcp/oauth/callback/signed-in` }
    await api.put(`/api/config?${q(agent)}`, { config: { mcp_servers: { 'signed-in': { oauth } } }, profile: agent })
    const { flow_id } = await api.post(`/api/mcp/servers/signed-in/auth?${q(agent)}`)
    const status = async () => (await api.get(`/api/mcp/oauth/flows/${flow_id}?${q(agent)}`)).status
    expect(await status()).toBe('authorization_required')
    expect(await api.post(`/api/mcp/servers/other/test?${q(agent)}`)).toMatchObject({ ok: true })
    await sleep(1000)
    expect(await status(), fixed('A sign-in under way')).toBe('error')
  })
})
