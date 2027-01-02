// What an agent asks to connect from a chat when it's a server of its own (src/state/hosted-apps-chat.ts): a program
// to run, or an address. Hermes runs, reaches and keeps nothing before the person's yes, and the card has exactly what
// that's a yes to. Then the agent goes on with it, whatever the answer was. The chats here are the app's own.
//
// No Nous account comes of any of it (hosted-apps.contract.ts says more): this agent isn't allowed to make one.

import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { promisify } from 'node:util'
import { QueryClient } from '@tanstack/react-query'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { startGateway, stopGateway } from '@/hermes/gateway'
import { keyOf, useConnections, type AppServer } from '@/state/apps'
import { answerApproval, callGiven, createChat, forgetChats, getChat, openChat, send, wireChats } from '@/state/chats'
import { allowChatConnect, signInFromChat, signsIn, skipChatConnect, stageOf, useChatConnects, wireChatConnects } from '@/state/hosted-apps-chat'
import { olderThan } from '../../shared/native-app.ts'
import { GATEWAY, HERMES, MODEL, MURMUR, agentName, allowSignIn, api, connect, fixed, modelRequests, nousOnDisk, q, removeAgent, sleep } from './client'
import { toolsTag } from './fake-model'

const run = promisify(execFile)
const qc = new QueryClient()
const agent = agentName('connects')
const p = q(agent)
/** In 1.0.0 an agent can only ask about servers it has. */
const ADDS = !olderThan(HERMES.version, '1.0.1')

const inHermes = async (script: string, ...given: string[]) => (await run('docker', ['exec', HERMES.container, 'sh', '-c', script, '_', ...given])).stdout

const PROGRAM = '/tmp/notes.mjs'
const RAN = '/tmp/notes.ran'
/** A small MCP server that's run as a program, which writes down each time it is. With `--key`, it needs the right one. */
const NOTES = `
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
appendFileSync('${RAN}', process.argv.slice(2).join(' ') + '\\n')
if (process.argv.includes('--key') && process.env.NOTES_KEY !== 'contract-right-key') process.exit(1)
const answer = (id, result) => console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  if (method === 'initialize') answer(id, { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'notes', version: '1' } })
  else if (method === 'tools/list') answer(id, { tools: [{ name: 'search', description: 'Searches your notes.', inputSchema: { type: 'object', properties: {} } }] })
  else if (method === 'tools/call') answer(id, { content: [{ type: 'text', text: 'Bin day is Thursday.' }] })
  else if (id !== undefined) answer(id, {})
})`
/** The times it was run, by what it was given. */
const ran = async () => (await inHermes(`cat ${RAN} 2>/dev/null || true`)).split('\n').slice(0, -1)

beforeAll(async () => {
  startGateway()
  wireChats()
  wireChatConnects(qc)
  const socket = await connect()
  await socket.request('profiles.create', { name: agent, share_auth: true }, 120_000)
  socket.close()
  await api.put(`/api/config?${p}`, { config: { nous: { guest: false } } })
  await inHermes(`printf %s "$1" > ${PROGRAM}`, NOTES)
})
afterEach(async () => {
  for (const { name } of await servers()) await api.delete(`/api/mcp/servers/${name}?${p}`)
  await inHermes(`rm -f ${RAN}`)
})
afterAll(async () => {
  expect(await nousOnDisk()).toEqual({ auth: false, shared: false })
  await removeAgent(agent)
  await inHermes(`rm -f ${PROGRAM}`)
  stopGateway()
})

const servers = async () => (await api.get<{ servers: (AppServer & { args: string[] })[] }>(`/api/mcp/servers?${p}`)).servers
type Call = { name: string; args: Record<string, unknown> }
const asks = (action: string, server: object): Call => ({ name: 'manage_connections', args: { action, connectors: [{ mcp: true, ...server }] } })
const notes = (...args: string[]) => ({ name: 'notes', command: 'node', args: [PROGRAM, ...args] })
/** The agent using what it was given. */
const uses = (tool: string, given = {}): Call => ({ name: 'tool_call', args: { calls: [{ name: tool, arguments: given }] } })
const SEARCH = uses('mcp__notes__search')

const cardIn = (id: string) => useChatConnects.getState()[getChat(id)!.runtimeId!]
/** What the card's about. */
const rowIn = (id: string) => cardIn(id)!.targets[0]
const steps = (id: string) => getChat(id)!.items.flatMap((i) => (i.kind === 'tool' ? [i.label] : []))

/** Says something that has the agent do these, and gives the card it asks with. */
async function ask(id: string, text: string, ...calls: Call[]) {
  await send(id, `${text} ${toolsTag(calls)}`)
  await vi.waitFor(() => expect(cardIn(id)?.settled).toBe(false), { timeout: 60_000, interval: 50 })
  return { opId: cardIn(id)!.opId, t: rowIn(id) }
}

/** Waits for the reply's end, with a yes to using a server that Hermes isn't told to trust. What the agent heard from what it did. */
async function over(id: string) {
  await vi.waitFor(
    () => {
      const { items, status } = getChat(id)!
      for (const i of items) if (i.kind === 'approval' && i.status === 'pending') answerApproval(id, i.requestId, 'once')
      expect(status).toBe('idle')
    },
    { timeout: 60_000, interval: 100 },
  )
  const { messages } = (await modelRequests()).findLast((r) => r.body.tools?.length)!.body as { messages: { role: string; content: string }[] }
  return messages.slice(messages.findLastIndex((m) => m.role === 'user') + 1).flatMap((m) => (m.role === 'tool' ? [m.content] : []))
}

describe.runIf(ADDS)('a server an agent asks for', () => {
  it('isn’t run or kept before a yes, to exactly what it would run: then the agent goes on to use it', async () => {
    const id = await createChat(agent)
    const { opId, t } = await ask(id, 'What’s in my notes?', asks('install', notes('--folder', '/home/ada/My notes')), SEARCH)
    const target = `node ${PROGRAM} --folder '/home/ada/My notes'`
    expect(t).toMatchObject({ kind: 'mcp', action: 'install', state: 'pending', update: false, keys: [], launch: { kind: 'stdio', target } })
    expect(steps(id)).toEqual(['Asking to add Notes'])
    await sleep(2000)
    expect([await ran(), await servers()]).toEqual([[], []])

    expect(await allowChatConnect(opId, 'notes')).toBe(true)
    expect((await over(id)).at(-1)).toContain('Bin day is Thursday.')
    expect(rowIn(id).state).toBe('connected')
    expect(steps(id)[0]).toBe('Adding Notes')
    expect(await ran()).toContain('--folder /home/ada/My notes')
    expect(await servers()).toEqual([expect.objectContaining({ name: 'notes', command: 'node', args: notes('--folder', '/home/ada/My notes').args, enabled: true })])
  })

  it.each([
    ['let go', (id: string, opId: string) => skipChatConnect(qc, agent, opId, ['notes']).then(() => id)],
    ['talked past', (id: string) => send(id, 'What day is it?').then(() => id)],
  ])('%s, leaves nothing behind, and the agent goes on at once', async (_, answer) => {
    const id = await createChat(agent)
    const { opId } = await ask(id, 'What’s in my notes?', asks('install', notes()))
    const from = Date.now()
    await answer(id, opId)
    await over(id)
    expect(Date.now() - from).toBeLessThan(20_000)
    expect([await ran(), await servers()]).toEqual([[], []])
    expect(steps(id)).toEqual(['Asking to add Notes'])
  })

  it('takes its key on the card, and the right one after a wrong one, neither of which the agent reads', async () => {
    const id = await createChat(agent)
    const { opId, t } = await ask(id, 'What’s in my notes?', asks('install', { ...notes('--key'), env_keys: ['NOTES_KEY'] }), SEARCH)
    expect(t.keys).toEqual([expect.objectContaining({ name: 'NOTES_KEY', required: true })])
    await allowChatConnect(opId, 'notes', { NOTES_KEY: 'contract-wrong-key' })
    await vi.waitFor(() => expect(stageOf(rowIn(id))).toBe('failed'), { timeout: 30_000, interval: 50 })
    expect(rowIn(id)).toMatchObject({ detail: expect.stringMatching(/./), keys: t.keys })
    expect(await servers()).toEqual([])

    await allowChatConnect(opId, 'notes', { NOTES_KEY: 'contract-right-key' })
    expect((await over(id)).at(-1)).toContain('Bin day is Thursday.')
    expect(JSON.stringify([await modelRequests(), getChat(id)])).not.toMatch(/contract-(right|wrong)-key/)
  })

  it('changes, goes off and on again, and goes away, each only with a yes', async () => {
    await api.post(`/api/mcp/servers?${p}`, { ...notes(), profile: agent })
    const id = await createChat(agent)
    const now = async () => (await servers()).map(({ args, enabled }) => ({ args: args.slice(1), enabled }))
    for (const [call, asked, step, before, after] of [
      [asks('install', notes('--all')), { update: true, launch: { target: `node ${PROGRAM} --all`, previous_target: `node ${PROGRAM}` } }, 'Changing Notes', [{ args: [], enabled: true }], [{ args: ['--all'], enabled: true }]],
      [asks('disable', { name: 'notes' }), { action: 'disable' }, 'Turning off Notes', [{ args: ['--all'], enabled: true }], [{ args: ['--all'], enabled: false }]],
      [asks('enable', { name: 'notes' }), { action: 'enable' }, 'Turning on Notes', [{ args: ['--all'], enabled: false }], [{ args: ['--all'], enabled: true }]],
      [asks('remove', { name: 'notes' }), { action: 'remove' }, 'Removing Notes', [{ args: ['--all'], enabled: true }], []],
    ] as const) {
      const { opId, t } = await ask(id, 'About my notes', call)
      expect(t).toMatchObject(asked)
      expect(await now()).toEqual(before)
      await allowChatConnect(opId, 'notes')
      await over(id)
      expect(await now()).toEqual(after)
      expect(steps(id).at(-1)).toBe(step)
    }
  })

  it('is still asked about when the chat’s opened again, and can be answered there', async () => {
    const id = await createChat(agent)
    const { opId, t } = await ask(id, 'What’s in my notes?', asks('install', notes()))
    // (As after a reload.)
    forgetChats(() => true)
    useChatConnects.setState({}, true)
    await openChat(id, agent)
    expect(cardIn(id)).toMatchObject({ opId, settled: false, targets: [{ name: 'notes', state: 'pending', launch: t.launch }] })
    await allowChatConnect(opId, 'notes')
    await over(id)
    expect(await servers()).toHaveLength(1)
  })

  it('can’t be answered about when someone gave it a capital letter, which the card says', async () => {
    await api.post(`/api/mcp/servers?${p}`, { ...notes(), name: 'Notes', profile: agent })
    const id = await createChat(agent)
    const { opId, t } = await ask(id, 'Turn my notes off', asks('disable', { name: 'Notes' }))
    await allowChatConnect(opId, t.name)
    expect(rowIn(id), fixed("A capital in a server's name")).toMatchObject({ state: 'pending', trouble: '' })
    await skipChatConnect(qc, agent, opId, [t.name])
    await over(id)
  })
})

// An agent may only ask for an address that's https, or on the computer it's on: so the sign-in, which isn't, is there too.
describe.runIf(ADDS)('one that’s signed in to', () => {
  const port = new URL(MODEL.local).port
  const cards = { name: 'cards', url: `http://127.0.0.1:${port}/signin/mcp` }
  const PRESENT = uses('mcp__cards__present', { id: 'dinner', summary: 'For two' })
  const CARD = '::richui{id='
  let there: ChildProcess
  beforeAll(async () => {
    const script = `
      const net = require('node:net')
      net.createServer((from) => {
        const to = net.connect(${port}, 'host.docker.internal')
        from.pipe(to).pipe(from)
        for (const s of [from, to]) s.on('error', () => (from.destroy(), to.destroy()))
      }).listen(${port}, '127.0.0.1', () => console.log('there'))
      process.stdin.resume().on('end', () => process.exit())`
    there = spawn('docker', ['exec', '-i', HERMES.container, 'node', '-e', script], { stdio: ['pipe', 'pipe', 'inherit'] })
    await once(there.stdout!, 'data')
  })
  // (It ends with what it's read from.)
  afterAll(() => void there.stdin!.end())

  /** Whoever's signing in allows it, in the tab that was opened for it. */
  const tab = () => ({ closed: false, close() {}, location: { replace: (url: string) => void allowSignIn(url) } }) as unknown as Window
  const works = () => api.post(`/api/mcp/servers/cards/test?${p}`)

  it('is signed in to first: then Hermes adds it, and the agent goes on to use it', async () => {
    const id = await createChat(agent)
    const { opId, t } = await ask(id, 'Make me a card', asks('install', { ...cards, auth: 'oauth' }), PRESENT)
    expect(t).toMatchObject({ update: false, launch: { kind: 'remote', target: cards.url } })
    // (A Hermes whose dashboard keeps the chats takes "auth" for a secret: there it's a yes first, and then the sign-in.)
    expect(signsIn(t, callGiven(id, cardIn(id)!.toolCallId!))).toBe(GATEWAY)
    expect(await servers()).toEqual([])
    await signInFromChat(qc, agent, opId, 'cards', tab())
    expect((await over(id)).at(-1)).toContain(CARD)
    expect(rowIn(id).state).toBe('connected')
    expect(await servers()).toEqual([expect.objectContaining({ name: 'cards', url: cards.url, auth: 'oauth' })])
  })

  it('is signed in to again from the chat once that has ended, and stays so', async () => {
    const id = await createChat(agent)
    const first = await ask(id, 'Make me a card', asks('install', { ...cards, auth: 'oauth' }), PRESENT)
    await signInFromChat(qc, agent, first.opId, 'cards', tab())
    await over(id)
    await fetch(`${MODEL.local}/signin/_end`, { method: 'POST' })

    const { opId, t } = await ask(id, 'Sign in again', asks('authorize', { name: 'cards' }))
    expect(signsIn(t, undefined)).toBe(true)
    await signInFromChat(qc, agent, opId, 'cards', tab())
    const own = () => useConnections.getState()[keyOf(agent, 'cards')]
    await vi.waitFor(() => expect(stageOf(rowIn(id), own())).toBe('done'), { timeout: 40_000, interval: 100 })
    await over(id)
    expect(await works()).toMatchObject({ ok: true })
    // Until 1.1.2 Hermes puts the old sign-in back as it lets go of its own, up to ten seconds later.
    if (olderThan(HERMES.version, '1.1.2')) await sleep(10_000)
    expect(await works()).toMatchObject({ ok: true })
  })

  it('has a sign-in of Hermes’s own that only comes back to the computer it’s on', async () => {
    const id = await createChat(agent)
    const { opId } = await ask(id, 'Make me a card', asks('install', { ...cards, name: 'new-cards', auth: 'oauth' }))
    await allowChatConnect(opId, 'new-cards')
    await vi.waitFor(() => expect(rowIn(id).url).toBeTruthy(), { timeout: 30_000, interval: 50 })
    expect(new URL(rowIn(id).url!).searchParams.get('redirect_uri'), fixed("An app's sign-in, from a chat")).not.toContain(MURMUR)
    await skipChatConnect(qc, agent, opId, ['new-cards'])
    await over(id)
    expect(await servers()).toEqual([])
  })
})
