// Long chats stay light (src/state/long-chats.ts). What Murmur sets on an
// agent is what Hermes acts on: a chat is summarized by 128K instead of at
// three quarters of the window, an older tool result is sent to the model as
// one line once the chat is past 48K, and a new agent starts out the way the
// main agent works. The fake model's window
// is 256K (Hermes's guess for a model it can't look up), so Hermes on its own
// summarizes at 192K.

import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest'
import { startGateway, stopGateway } from '@/hermes/gateway'
import { createAgent } from '@/state/agents'
import { LIGHT } from '@/state/long-chats'
import { hideDesktopToolsets } from '@/state/toolsets'
import { agentName, api, connect, modelRequests, newChat, q, removeAgent, sleep, turn, type Socket } from './client'

type Compression = { threshold_tokens?: unknown; proactive_prune_tokens?: unknown }

let socket: Socket
const made: string[] = []
let mainBefore: Compression = {}

const compressionOf = async (agent: string) =>
  (await api.get<{ compression?: Compression }>(`/api/config?${q(agent)}&include_defaults=false`)).compression ?? {}
const setCompression = (agent: string, compression: Compression) =>
  api.put(`/api/config?${q(agent)}`, { config: { compression } })

/** An agent made the way Hermes itself (or Hermes Desktop) makes one, which Murmur hasn't set up. */
async function plainAgent(what: string) {
  const name = agentName(what)
  await socket.request('profiles.create', { name, share_auth: true }, 120_000)
  made.push(name)
  return name
}

/** createAgent writes Murmur's settings without waiting for them; waits until they're there. */
async function settled(agent: string) {
  for (let tries = 0; tries < 40; tries++) {
    const compression = await compressionOf(agent)
    if (compression.threshold_tokens) return compression
    await sleep(250)
  }
  throw new Error(`Murmur's settings never reached ${agent}`)
}

/** What Hermes said while it answered the last message of a long chat, once the one before said the chat holds `tokens`. */
async function longChat(agent: string, tokens: number) {
  const { runtime } = await newChat(socket, agent)
  // Long enough to outgrow the recent messages Hermes keeps word for word.
  for (let n = 1; n <= 16; n++)
    await turn(
      socket,
      runtime,
      `Turn ${n}: ${'All the words of a long message. '.repeat(600)}[[say: Reply ${n}]]`,
      agent,
    )
  await turn(socket, runtime, `Fill it [[say: Full]] [[tokens: ${tokens}]]`, agent)
  const before = socket.events.length
  await turn(socket, runtime, 'And now? [[say: Done]]', agent)
  return socket.events
    .slice(before)
    .filter((e) => e.session_id === runtime && e.type === 'status.update')
    .map((e) => (e.payload as { kind?: string }).kind)
}

/**
 * The tool results the model is sent at the last step of a long chat: one
 * result of about 47,000 characters (under what the terminal hands back whole),
 * twenty-some messages back, and a step with a tool once the chat holds 60K.
 */
async function toolResultsAfterALongChat(agent: string) {
  const { runtime } = await newChat(socket, agent)
  await turn(socket, runtime, `Count [[tool: terminal {"command":"seq -f 'line %020g' 1 1800"}]]`, agent)
  // Out of the last twenty messages, which are always sent whole.
  for (let n = 1; n <= 11; n++) await turn(socket, runtime, `Next ${n} [[say: Ok ${n}]]`, agent)
  await turn(socket, runtime, 'And now? [[tool: terminal {"command":"echo hi"}]] [[tokens: 60000]]', agent)
  type Message = { role: string; content?: unknown }
  const last = (await modelRequests())
    .map((r) => (r.body as { messages?: Message[] }).messages ?? [])
    .findLast((messages) => String(messages.findLast((m) => m.role === 'user')?.content).startsWith('And now?'))
  return (last ?? []).filter((m) => m.role === 'tool').map((m) => String(m.content))
}

beforeAll(async () => {
  startGateway()
  socket = await connect()
  // The main agent as Hermes leaves it, so the agents here have nothing to take from it.
  mainBefore = await compressionOf('default')
  await setCompression('default', { threshold_tokens: null, proactive_prune_tokens: 0 })
})
afterAll(async () => {
  await setCompression('default', {
    threshold_tokens: mainBefore.threshold_tokens ?? null,
    proactive_prune_tokens: mainBefore.proactive_prune_tokens ?? 0,
  }).catch(() => {})
  for (const agent of made) await removeAgent(agent).catch(() => {})
  socket?.close()
  stopGateway()
})

describe('a long chat', () => {
  it('is summarized by 128K once Murmur has set its agent up, where Hermes alone waits until 192K', async () => {
    const agent = await plainAgent('plain')
    expect(await longChat(agent, 140_000)).not.toContain('compacting')

    // Murmur catching an agent made in another app (useDesktopToolsSync).
    await hideDesktopToolsets(agent)
    expect(await compressionOf(agent)).toMatchObject(LIGHT)
    const kinds = await longChat(agent, 140_000)
    expect(kinds).toContain('compacting')
    expect(kinds.lastIndexOf('compacted')).toBeGreaterThan(kinds.indexOf('compacting'))
  })

  it('sends an older tool result as one line from the next step past 48K', async () => {
    const plain = await plainAgent('untrimmed')
    const results = await toolResultsAfterALongChat(plain)
    // Hermes alone sends it whole, every step.
    expect(Math.max(...results.map((r) => r.length))).toBeGreaterThan(40_000)

    const agent = await createAgent({ name: agentName('trim'), hue: 140, role: 'Reads long things' })
    made.push(agent)
    await settled(agent)
    const trimmed = await toolResultsAfterALongChat(agent)
    expect(trimmed.every((r) => r.length < 1000)).toBe(true)
    // Hermes 0.22.7 summarizes the command. Where Hermes archives the result it says where to find it.
    const marker = inject('hermes').version === '0.22.7' ? '[terminal] ran `seq ' : 'full result:'
    expect(trimmed).toContainEqual(expect.stringContaining(marker))
  })

  it('starts a new agent out the way the main agent works, and keeps what an agent was given', async () => {
    await setCompression('default', { threshold_tokens: 100_000 })
    const agent = await createAgent({ name: agentName('follow'), hue: 20, role: 'Follows the lead' })
    made.push(agent)
    expect(await settled(agent)).toMatchObject({
      threshold_tokens: 100_000,
      proactive_prune_tokens: LIGHT.proactive_prune_tokens,
    })

    await setCompression(agent, { threshold_tokens: 150_000 })
    await hideDesktopToolsets(agent)
    expect(await compressionOf(agent)).toMatchObject({ threshold_tokens: 150_000 })
  })
})
