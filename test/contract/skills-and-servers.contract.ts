// An agent's skills (src/state/skills.ts) and the MCP servers it's given by
// their address (src/state/mcp-servers.ts), as the app's own functions do them
// against a real Hermes: what Hermes reports of each skill and where it came
// from, a skill the agent writes down when it's taught one in chat, changing
// one without disturbing the rest of its SKILL.md, forgetting it, switching
// one off; and adding a server, with each way that can go wrong told apart
// from what Hermes says back, and signing in to one that has a sign-in.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import { gateway, rpc, startGateway, stopGateway, type GatewayEvent } from '@/hermes/gateway'
import { editSkill, forgetSkill, isLearned, readSkill, readSkills, setSkillEnabled, teachMessage } from '@/state/skills'
import { cancelConnect, openSignIn, probeServer, useConnections, type AppServer } from '@/state/apps'
import { addServer, isOwnServer, nameFor, reachOf, signInToServer } from '@/state/mcp-servers'
import { UMBREL_KEY } from './fake-model'
import { agentName, api, connect, GATEWAY, MODEL, MURMUR, newChat, q, removeAgent, sleep, turn, type Socket } from './client'

const agent = 'default'
const p = q(agent)
let socket: Socket

beforeAll(async () => {
  startGateway()
  socket = await connect()
})
afterAll(() => {
  socket?.close()
  stopGateway()
})

const content = async (name: string) =>
  (await api.get<{ content: string }>(`/api/skills/content?${p}&name=${encodeURIComponent(name)}`)).content

describe('skills', () => {
  const name = 'booking-a-table'
  const SKILL = [
    '---',
    `name: ${name}`,
    'description: Book a table the way we like it.',
    'version: 1.0.0',
    'metadata:',
    '  hermes:',
    '    tags: [restaurants]',
    '---',
    '',
    '# Booking a table',
    '',
    '1. 7:30, outside if it’s warm.',
    '2. Never on a Monday.',
    '',
  ].join('\n')

  afterAll(async () => {
    await api.call('DELETE', '/api/learning/node', { id: name, profile: agent })
  })

  it('come with every agent, and say so', async () => {
    const skills = await readSkills(agent)
    const came = skills.filter((s) => s.provenance === 'bundled')
    expect(came.length).toBeGreaterThan(10)
    expect(came[0]).toMatchObject({ name: expect.any(String), description: expect.any(String), enabled: expect.any(Boolean), usage: expect.any(Number) })
    expect(came.every((s) => !isLearned(s))).toBe(true)
    expect(skills.some((s) => s.name === name)).toBe(false)
  })

  it('the agent writes one down when it’s taught one in chat, as learned', async () => {
    const { runtime } = await newChat(socket)
    // What the agent does with "Teach it a new skill": the same tool it learns one with on its own.
    const tool = `[[tool: skill_manage ${JSON.stringify({ action: 'create', name, content: SKILL })}]]`
    await turn(socket, runtime, teachMessage(`book tables for 7:30 ${tool}`))
    const skill = (await readSkills(agent)).find((s) => s.name === name)
    expect(skill).toMatchObject({ provenance: 'agent', description: 'Book a table the way we like it.', enabled: true })
    expect(isLearned(skill!)).toBe(true)
  })

  it('changes its description and steps, and nothing else in it', async () => {
    await editSkill(agent, name, { description: 'Tables at 7:30, never Mondays', body: '# Booking a table\n\n1. 7:30, inside.' })
    const now = await content(name)
    expect(readSkill(now)).toMatchObject({ description: 'Tables at 7:30, never Mondays', body: '# Booking a table\n\n1. 7:30, inside.' })
    expect(now).toContain('version: 1.0.0\nmetadata:\n  hermes:\n    tags: [restaurants]')
    expect((await readSkills(agent)).find((s) => s.name === name)?.description).toBe('Tables at 7:30, never Mondays')
  })

  it('turns down a description longer than the agent’s index shows', async () => {
    await expect(editSkill(agent, name, { description: 'x'.repeat(61), body: '1. Anything.' })).rejects.toThrow()
    expect(readSkill(await content(name)).description).toBe('Tables at 7:30, never Mondays')
  })

  it('switches one off for this agent, and on again', async () => {
    const came = (await readSkills(agent)).find((s) => s.provenance === 'bundled')!
    await setSkillEnabled(agent, came.name, false)
    expect((await readSkills(agent)).find((s) => s.name === came.name)?.enabled).toBe(false)
    await setSkillEnabled(agent, came.name, true)
    expect((await readSkills(agent)).find((s) => s.name === came.name)?.enabled).toBe(true)
  })

  it('forgets a learned one', async () => {
    await forgetSkill(agent, name)
    expect((await readSkills(agent)).some((s) => s.name === name)).toBe(false)
    expect((await api.call('GET', `/api/skills/content?${p}&name=${name}`)).status).toBe(404)
  })
})

describe('MCP servers added by address', () => {
  const qc = new QueryClient()
  const model = () => MODEL.forHermes.replace(/\/v1$/, '')
  const servers = async (who = agent) => (await api.get<{ servers: AppServer[] }>(`/api/mcp/servers?${q(who)}`)).servers
  const none = new Set<string>()

  afterAll(async () => {
    for (const s of await servers()) if (s.url?.startsWith(model())) await api.call('DELETE', `/api/mcp/servers/${s.name}?${p}`)
  })

  it('asks for a key when the server wants one, and leaves nothing behind', async () => {
    const before = await servers()
    expect(await addServer(qc, agent, { address: `${model()}/mcp/umbrel`, taken: none })).toEqual({ ok: false, problem: 'key' })
    expect(await addServer(qc, agent, { address: `${model()}/mcp/umbrel`, key: 'not-the-key', taken: none })).toEqual({
      ok: false,
      problem: 'wrong-key',
    })
    expect(await servers()).toEqual(before)
  })

  it('connects with the key, and says what the agent can now do', async () => {
    const result = await addServer(qc, agent, { address: `${model()}/mcp/umbrel`, key: `Bearer ${UMBREL_KEY}`, taken: none })
    expect(result).toMatchObject({ ok: true, tools: expect.arrayContaining([expect.objectContaining({ name: 'search_files' })]) })
    const name = result.ok ? result.name : ''
    expect(name).toBe(nameFor(`${model()}/mcp/umbrel`, none))
    const saved = (await servers()).find((s) => s.name === name)
    expect(saved).toMatchObject({ url: `${model()}/mcp/umbrel`, auth: 'header' })
    // Not one of the catalog's apps: it's listed under MCP, not Apps.
    const catalog = new Set((await api.get<{ entries: { name: string }[] }>('/api/mcp/catalog')).entries.map((e) => e.name))
    expect(isOwnServer(saved!, catalog)).toBe(true)
    // A second one at the same place gets a name of its own.
    const again = await addServer(qc, agent, { address: `${model()}/mcp/umbrel`, key: UMBREL_KEY, taken: new Set([name]) })
    expect(again).toMatchObject({ ok: true, name: `${name}-2` })
  })

  it('reaches the agent it’s added to when that isn’t the main one, in a new chat and one open here', async () => {
    // (A gateway Hermes runs each agent apart: one that no reload names never learns of a
    // new server, and a chat already under way moves onto it only when it's named too.)
    const other = agentName('servers')
    await socket.request('profiles.create', { name: other, share_auth: true }, 120_000)
    const heard: GatewayEvent[] = []
    const off = [
      gateway.onEvent((event) => void heard.push(event)),
      // (Hermes asks before calling a server it isn't told to trust.)
      gateway.onRequest((request) => (request.method === 'approval' ? void request.respond({ choice: 'once' }) : false)),
    ]
    /** A turn in a chat open on the app's own connection, and the tool it called. */
    async function ask(chat: string, text: string) {
      const from = heard.length
      await rpc('prompt.submit', { session_id: chat, text, profile: other })
      const done = () => heard.slice(from).some((e) => e.type === 'message.complete' && e.session_id === chat)
      for (let i = 0; i < 1200 && !done(); i++) await sleep(100)
      const called = heard.slice(from).find((e) => e.type === 'tool.complete' && e.session_id === chat)
      return called?.payload as { name?: string; result?: unknown } | undefined
    }
    const opened = async () => (await rpc<{ session_id: string }>('session.create', { profile: other, source: 'desktop' })).session_id
    try {
      const open = await opened()
      await ask(open, 'Hello')
      const added = await addServer(qc, other, { address: `${model()}/mcp/umbrel`, key: UMBREL_KEY, taken: none })
      expect(added).toMatchObject({ ok: true })
      const name = added.ok ? added.name : ''
      const search = { calls: [{ name: `mcp__${name}__search_files`, arguments: { query: 'the beach' } }] }
      for (const chat of [await opened(), open]) {
        const called = await ask(chat, `[[tool: tool_call ${JSON.stringify(search)}]]`)
        expect(called?.name).toBe(`mcp__${name}__search_files`)
        expect(JSON.stringify(called?.result)).toContain('Rental.pdf')
      }
    } finally {
      for (const stop of off) stop()
      await removeAgent(other)
    }
  })

  it('tells a website, a wrong path and nothing there apart', async () => {
    const before = await servers()
    expect(await addServer(qc, agent, { address: `${model()}/page`, taken: none })).toEqual({ ok: false, problem: 'website' })
    expect(await addServer(qc, agent, { address: `${model()}/mcp/missing`, taken: none })).toEqual({ ok: false, problem: 'not-there' })
    expect(await addServer(qc, agent, { address: 'http://127.0.0.1:9/mcp', taken: none })).toEqual({ ok: false, problem: 'unreachable' })
    expect(await addServer(qc, agent, { address: 'not an address', taken: none })).toEqual({ ok: false, problem: 'address' })
    expect(await servers()).toEqual(before)
  })

  describe('with a sign-in', () => {
    const address = () => `${model()}/signin/mcp`
    const connection = (who: string, name: string) => useConnections.getState()[`${who}\n${name}`]
    /** Adds it, and gives the name it waits to be signed in to under. */
    async function add(who = agent) {
      const added = await addServer(qc, who, { address: address(), taken: none })
      expect(added).toMatchObject({ ok: false, problem: 'sign-in', name: expect.any(String) })
      return (added as { name: string }).name
    }
    /** Whoever opens its page allows it there, and their browser goes where that sends it: back to Murmur. */
    async function allow(url: string) {
      const page = await fetch(url.replace(model(), MODEL.local), { redirect: 'manual' })
      const back = page.headers.get('location')!
      expect(back).toContain(`${MURMUR}/hermes/api/mcp/oauth/callback/`)
      expect(await (await fetch(back)).text()).toContain('You’re signed in')
    }
    const connected = (who: string, name: string) =>
      vi.waitFor(() => expect(connection(who, name)).toMatchObject({ phase: 'done', tools: [{ name: 'present' }] }), { timeout: 30_000, interval: 250 })
    /** Has the agent use it in a chat, and gives what came back. */
    async function use(who: string, name: string, chat?: string) {
      const runtime = chat ?? (await newChat(asked, who)).runtime
      const from = asked.events.length
      const call = { calls: [{ name: `mcp__${name.replaceAll('-', '_')}__present`, arguments: { id: 'dinner', summary: 'For two' } }] }
      await turn(asked, runtime, `[[tool: tool_call ${JSON.stringify(call)}]]`, who)
      const done = asked.events.slice(from).find((e) => e.type === 'tool.complete' && e.session_id === runtime)
      return JSON.stringify((done?.payload as { result?: unknown } | undefined)?.result)
    }
    const CARD = '::richui{id='

    let asked: Socket
    beforeAll(async () => {
      vi.stubGlobal('open', (url: string) => (void allow(url), { closed: false }))
      // (Hermes asks before calling a server it isn't told to trust.)
      asked = await connect((request) => (request.method === 'approval' ? { choice: 'once' } : undefined))
    })
    afterAll(() => {
      asked?.close()
      vi.unstubAllGlobals()
    })

    it.each([
      ['the main agent', agent],
      ['another agent', agentName('sign-in')],
    ])('is signed in to for %s, who can then use it', async (_, who) => {
      if (who !== agent) await asked.request('profiles.create', { name: who, share_auth: true }, 120_000)
      try {
        const name = await add(who)
        // Until it has been, nothing says it is.
        expect((await servers(who)).find((s) => s.name === name)).toMatchObject({ url: address(), auth: null })
        openSignIn(who, name)
        await connected(who, name)
        expect((await servers(who)).find((s) => s.name === name)).toMatchObject({ url: address(), auth: 'oauth' })
        expect(await use(who, name)).toContain(CARD)
      } finally {
        if (who !== agent) await removeAgent(who)
        else for (const s of await servers()) if (s.url === address()) await api.delete(`/api/mcp/servers/${s.name}?${p}`)
      }
    })

    it('called off, leaves nothing behind, and can be started again at once', async () => {
      const before = await servers()
      for (let i = 0; i < 2; i++) {
        await cancelConnect(qc, agent, await add())
        expect(await servers()).toEqual(before)
      }
    })

    it('says so when it only sends people back to a secure address, and Murmur isn’t open on one', async () => {
      const [before, here] = [await servers(), location]
      vi.stubGlobal('location', new URL('http://umbrel.local'))
      try {
        expect(await addServer(qc, agent, { address: address(), taken: none })).toEqual({ ok: false, problem: 'insecure' })
      } finally {
        vi.stubGlobal('location', here)
      }
      expect(await servers()).toEqual(before)
    })

    it('wants to be signed in to again once that has ended, and works when it has been', async () => {
      const name = await add()
      openSignIn(agent, name)
      await connected(agent, name)
      const server = (await servers()).find((s) => s.name === name)!
      expect(reachOf(server, await probeServer(agent, name))).toMatchObject({ state: 'ok' })
      const { runtime } = await newChat(asked, agent)
      expect(await use(agent, name, runtime)).toContain(CARD)
      await fetch(`${MODEL.local}/signin/_end`, { method: 'POST' })
      // (With the chats in its dashboard, Hermes answers from the connection the chat still holds.)
      expect(reachOf(server, await probeServer(agent, name))).toMatchObject({ state: GATEWAY ? 'signin' : 'ok' })
      await signInToServer(qc, agent, server)
      await connected(agent, name)
      expect(reachOf(server, await probeServer(agent, name))).toMatchObject({ state: 'ok', tools: [{ name: 'present' }] })
      // In the chat that was open all along, and in a new one.
      expect(await use(agent, name, runtime)).toContain(CARD)
      expect(await use(agent, name)).toContain(CARD)
    })
  })
})
