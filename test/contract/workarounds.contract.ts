// What Murmur makes up for in Hermes (docs/hermes/workarounds.md). Each test holds Hermes to a gap that
// ours fills, so it fails on the first Hermes without it, and says which entry of that list to follow.
// The rest are beside what they're about: files in a group (groups), a step that needs your OK
// (approvals), a chat waiting on you (questions), hidden thinking (models), the newest chat (agents).

import { once } from 'node:events'
import http from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHermes } from '../../server/hermes.ts'
import { KEPT_MS } from '../../server/proxy.ts'
import { lookPath } from '../../shared/messengers.ts'
import { olderThan } from '../../shared/native-app.ts'
import { BOT_CHAT } from '@/state/agents'
import { GATEWAY, HERMES, MODEL, MURMUR, agentName, api, connect, fixed, modelRequests, newChat, q, removeAgent, sleep, turn, type Socket } from './client'
import { HERMES_PASSWORD, HERMES_USERNAME } from './harness'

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
  const at = MODEL.forHermes.replace(/\/v1$/, '')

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

  it('leaves out what it made of a picture, when what the agent reads is apart from your words', async () => {
    // (For a model that can't see, Hermes has the picture put into words, whatever the agent's own model can do.)
    await api.put(`/api/config?${q(agent)}`, { config: { agent: { image_input_mode: 'text' } } })
    const dot = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const read = async (apart: boolean) => {
      const { runtime } = await newChat(socket, agent)
      const { path } = await socket.raw<{ path: string }>('image.attach_bytes', { session_id: runtime, profile: agent, content_base64: dot, filename: 'dot.png' })
      const from = socket.events.length
      const words = 'What’s this?'
      await socket.raw('prompt.submit', {
        session_id: runtime, profile: agent, text: words, ...(apart && { api_text: `${words} And a note.` }), attachments: [{ path, mime: 'image/png' }],
      })
      await heard('message.complete', runtime, from)
      const { messages } = (await modelRequests()).findLast((r) => r.body.tools?.length)!.body
      return messages.findLast((m: { role: string }) => m.role === 'user').content as string
    }
    expect(await read(false)).toMatch(/image/i)
    expect(await read(true), fixed('A picture beside a note')).toBe('What’s this? And a note.')
  })

  it('leaves a chat that’s open without an app its agent gets', async () => {
    const { runtime } = await newChat(socket, agent)
    await turn(socket, runtime, 'Good morning', agent)
    await api.post('/api/mcp/servers', { name: 'cards', url: `${at}/mcp/cards`, profile: agent })
    const reload = { confirm: true, profile: agent }
    expect(await socket.raw('reload.mcp', reload)).toMatchObject({ status: 'reloaded' })
    // Named, it takes what it hadn't.
    expect(await socket.raw('reload.mcp', { ...reload, session_id: runtime }), fixed('A new app in open chats')).toMatchObject({ session: 'applied' })
  })

  // (A dashboard that keeps its chats doesn't while it's connected to an app for any of them.)
  it.runIf(olderThan(HERMES.version, '1.1.3'))('ends a sign-in that’s open when it checks another app', async () => {
    await api.post('/api/mcp/servers', { name: 'signed-in', url: `${at}/signin/mcp`, profile: agent })
    await api.post('/api/mcp/servers', { name: 'other', url: `${at}/mcp/cards`, profile: agent })
    const oauth = { redirect_uri: `${MURMUR}/hermes/api/mcp/oauth/callback/signed-in` }
    await api.put(`/api/config?${q(agent)}`, { config: { mcp_servers: { 'signed-in': { oauth } } }, profile: agent })
    const { flow_id } = await api.post(`/api/mcp/servers/signed-in/auth?${q(agent)}`)
    const status = async () => (await api.get(`/api/mcp/oauth/flows/${flow_id}?${q(agent)}`)).status
    expect(await status()).toBe('authorization_required')
    expect(await api.post(`/api/mcp/servers/other/test?${q(agent)}`)).toMatchObject({ ok: true })
    await expect.poll(status, { timeout: 5000, message: fixed('A sign-in under way') }).toBe('error')
  })
})

describe.runIf(!GATEWAY && olderThan(HERMES.version, '1.1.3'))('A Hermes whose dashboard keeps its chats still', () => {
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
  /** What it answers, asked itself over a connection that's kept, and how long until it hangs up. */
  async function hangsUp(path: string) {
    const credentials = { username: HERMES_USERNAME, password: HERMES_PASSWORD }
    const { headers } = await createHermes({ id: 'main', name: 'Hermes', url: HERMES.url, source: 'saved', credentials }).restAuth()
    const asked = http.get(HERMES.url + path, { headers, agent: new http.Agent({ keepAlive: true }) })
    const [answer] = (await once(asked, 'response')) as [http.IncomingMessage]
    const { socket } = answer
    await once(answer.resume(), 'end')
    const answered = performance.now()
    await once(socket, 'close')
    return { answer, ms: performance.now() - answered }
  }

  it('hangs up after an error, without saying so', async () => {
    const { answer, ms } = await hangsUp('/api/media?path=%00')
    expect(answer.statusCode, 'Hermes copes with this now, so the test needs something else that it fails on').toBe(500)
    expect(answer.headers.connection, fixed('After an error')).toBeUndefined()
    expect(ms, fixed('After an error')).toBeLessThan(1000)
  })

  it('goes through every add-on it could install to list how messengers are doing', async () => {
    /** How long it takes at its quickest, which is the least chats wait. */
    const ms = async (ask: () => Promise<unknown>) => {
      const took: number[] = []
      for (let i = 0; i < 6; i++) {
        const asked = performance.now()
        await ask()
        took.push(performance.now() - asked)
      }
      return Math.min(...took)
    }
    const one = await ms(() => api.post(lookPath('telegram', agent)))
    const all = await ms(() => api.get(`/api/messaging/platforms?${q(agent)}`))
    expect(all / one, fixed('How a messenger is doing')).toBeGreaterThan(5)
  })

  it('keeps a quiet connection for longer than Murmur does', async () => {
    const { ms } = await hangsUp('/api/status')
    expect(ms).toBeGreaterThan(KEPT_MS + 500)
  })
})
