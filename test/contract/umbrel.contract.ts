// What Murmur shows of an agent's Umbrel (src/features/umbrel/finds.ts) relies
// on how Hermes reports umbrelOS's tools: reached through tool search (one
// tool_call), they're reported live under their own names with the tool's text
// inside {"result": …}, a picture the tool returned is cached and named on a
// MEDIA: line, and the stored result is the same text wrapped as untrusted data
// (Murmur connects umbrelOS as a server to ask about first, umbrel-mcp.ts).
// umbrelOS 2.1 answers in new shapes, and 2.0 has no Photos. Murmur reads each
// by its shape, so both are asked here.

import { afterAll, beforeAll, describe, expect, it, inject } from 'vitest'
import { startGateway, stopGateway } from '@/hermes/gateway'
import { foundIn, gather } from '@/features/umbrel/finds'
import { photoId } from '@/features/umbrel/fake-umbrel'
import { shotOf } from '@/features/machine/shots'
import { askedWith, canBeAbout, type ToolCall } from '@shared/approval-text.ts'
import { UMBREL_KEY, UMBREL_MACHINE } from './fake-model'
import { api, connect, newChat, q, turn, type Socket } from './client'

let socket: Socket
const p = q('default')
const server = 'umbrel'

/**
 * Connects the agent to an Umbrel, as connectUmbrel does it: the key in the agent's .env, and no
 * asking first (Hermes's 'full' trust). Hermes asks before every call to a server marked untrusted,
 * reads included.
 */
async function connectTo(path: string, trust = 'full') {
  await api.call('DELETE', `/api/mcp/servers/${server}?${p}`).catch(() => {})
  const url = `${inject('model').forHermes.replace(/\/v1$/, '')}${path}`
  await api.post(`/api/mcp/servers?${p}`, { name: server, url, auth: 'header', bearer_token: UMBREL_KEY, profile: 'default' })
  await api.put(`/api/config?${p}`, { config: { mcp_servers: { [server]: { trust } } } })
  await socket.request('reload.mcp', { confirm: true })
}

beforeAll(async () => {
  startGateway()
  socket = await connect()
})
afterAll(async () => {
  await api.call('DELETE', `/api/mcp/servers/${server}?${p}`)
  socket?.close()
  stopGateway()
})

/** Asks the fake model to reach an umbrelOS tool the way a real agent does: through tool search. */
const ask = (tool: string, args: Record<string, unknown>) =>
  `[[tool: tool_call ${JSON.stringify({ calls: [{ name: `mcp__${server}__${tool}`, arguments: args }] })}]]`

async function call(tool: string, args: Record<string, unknown>) {
  const { runtime, stored } = await newChat(socket)
  await turn(socket, runtime, ask(tool, args))
  const done = socket.of(runtime).find((e) => e.type === 'tool.complete')
  const live = done?.payload as { name?: string; args?: unknown; result?: unknown } | undefined
  const res = await api.get<{ messages: { role: string; content: string }[] }>(`/api/sessions/${stored}/messages?${p}&order=latest&limit=50`)
  return { live, stored: res.messages.find((m) => m.role === 'tool')?.content }
}

describe('a machine’s screen', () => {
  beforeAll(() => connectTo('/mcp/umbrel'))

  it('keeps the screenshot each step at the machine hands back, live and in history alike', async () => {
    const args = { machineId: UMBREL_MACHINE, action: 'left_click', coordinate: [640, 400] }
    const { live, stored } = await call('control_machine', args)
    expect(live?.name).toBe('mcp__umbrel__control_machine')
    const shot = shotOf(live!.name!, live!.args, live!.result)
    expect(shot).toEqual({
      key: `umbrel/${UMBREL_MACHINE}`,
      machine: UMBREL_MACHINE,
      path: expect.stringMatching(/^\/opt\/data\/.+\.jpe?g$/),
      w: 1280,
      h: 800,
      at: [640, 400],
    })
    expect(shotOf('mcp__umbrel__control_machine', args, stored)).toEqual(shot)
  })

  it('keeps the one a look hands back', async () => {
    const { live } = await call('get_machine_screenshot', { machineId: UMBREL_MACHINE })
    expect(shotOf(live!.name!, live!.args, live!.result)).toMatchObject({ machine: UMBREL_MACHINE, w: 1280 })
  })
})

describe('umbrelOS 2.1', () => {
  beforeAll(() => connectTo('/mcp/umbrel-2.1'))

  it('finds photos and files in one search, live and in history alike', async () => {
    const { live, stored } = await call('search_files', { query: 'dog on the beach' })
    expect(live?.name).toBe('mcp__umbrel__search_files')
    expect(live?.args).toEqual({ query: 'dog on the beach' })
    expect(stored).toMatch(/^<untrusted_tool_result/)
    const found = foundIn(live!.name!, live!.args, live!.result)
    expect(found?.piece).toMatchObject({ kind: 'search', query: 'dog on the beach', photos: expect.arrayContaining([expect.objectContaining({ id: photoId(1) })]) })
    expect(found?.piece.kind === 'search' && found.piece.files.length).toBeGreaterThan(0)
    expect(foundIn('mcp__umbrel__search_files', { query: 'dog on the beach' }, stored)).toEqual(found)
  })

  it('opens a photo it found, and the card picks it out', async () => {
    const search = await call('search_files', { query: 'dog on the beach', scope: 'photos' })
    const look = await call('get_photo', { photoId: photoId(1), image: true })
    const pieces = [search, look].map(({ live }) => foundIn(live!.name!, live!.args, live!.result)!)
    expect(pieces[1].piece).toMatchObject({ kind: 'look', photo: { id: photoId(1), media: expect.stringMatching(/^\/opt\/data\/.+/), about: { name: 'IMG_4102.HEIC' } } })
    expect(foundIn('mcp__umbrel__get_photo', {}, look.stored)?.piece).toEqual(pieces[1].piece)
    expect(gather(pieces)).toEqual([expect.objectContaining({ kind: 'photos', looked: [photoId(1)] })])
  })

  it('reads what it did: an album made, a file moved', async () => {
    const album = await call('create_album', { name: 'Best of 2026', photoIds: [photoId(1), photoId(2)] })
    expect(foundIn(album.live!.name!, album.live!.args, album.live!.result)?.piece).toMatchObject({ kind: 'tidied', change: { did: 'album', count: 2, album: { name: 'Best of 2026' } } })
    const moved = await call('move', { path: '/Home/Downloads/Atlas of Birds.epub', toDirectory: '/Home/Documents' })
    expect(foundIn(moved.live!.name!, moved.live!.args, moved.live!.result)?.piece).toEqual({
      kind: 'filed',
      change: { did: 'moved', path: '/Home/Documents/Atlas of Birds.epub', from: '/Home/Downloads/Atlas of Birds.epub' },
    })
  })
})

describe('umbrelOS 2.0', () => {
  beforeAll(() => connectTo('/mcp/umbrel-2.0'))

  it('finds files by name, as it always did', async () => {
    const { live, stored } = await call('search_files', { query: 'receipt' })
    const found = foundIn(live!.name!, live!.args, live!.result)
    expect(found?.piece).toMatchObject({ kind: 'search', query: 'receipt', photos: [], filters: [] })
    expect(found?.piece.kind === 'search' && found.piece.files.map((f) => f.name)).toEqual(expect.arrayContaining(['IKEA receipt.pdf']))
    expect(foundIn('mcp__umbrel__search_files', { query: 'receipt' }, stored)).toEqual(found)
  })
})

// The card says what a call was given, and goes with that call. Hermes doesn't say which call it asks
// about, so Murmur goes by the arguments in the question: as JSON, passwords left out, cut short past
// 1,200 characters and marked so.
describe('asking before a tool is used', () => {
  beforeAll(() => connectTo('/mcp/umbrel', 'untrusted'))

  it('says what the call was given, the way the card reads it', async () => {
    const asked: string[] = []
    const asking = await connect((r) => {
      if (r.method !== 'approval') return undefined
      asked.push(String((r.params as { command?: unknown }).command))
      return { choice: 'deny' }
    })
    try {
      const about = async (args: Record<string, unknown>) => {
        const { runtime } = await newChat(asking)
        await turn(asking, runtime, ask('control_machine', args))
        const started = asking.of(runtime).find((e) => e.type === 'tool.start')?.payload as ToolCall
        expect(started).toMatchObject({ name: 'mcp__umbrel__control_machine', args })
        return started
      }
      const short = await about({ machineId: UMBREL_MACHINE, action: 'type', text: 'Olá, Maya' })
      const long = await about({ machineId: UMBREL_MACHINE, action: 'type', password: 'hunter2', text: 'Olá, Maya. '.repeat(120) })
      const [first, second] = asked
      const fits = (command: string) => [short, long].map((call) => canBeAbout(call, 'control_machine', command))
      expect(fits(first)).toEqual([true, false])
      expect(fits(second)).toEqual([false, true])
      expect(askedWith(first)).toEqual(askedWith(first, [short]))
      expect(askedWith(second)).toEqual({ command: expect.stringMatching(/Olá, Maya.*… · password: hidden$/), cut: true })
    } finally {
      asking.close()
    }
  })
})
