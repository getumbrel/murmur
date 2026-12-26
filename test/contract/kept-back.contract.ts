// Hermes keeps some of an agent's words back, by hiding the rows that hold them: a plugin can go over each
// reply before anyone reads it, and a wake can leave the agent with nothing to say. What the agent did in
// those rows still shows as it happens, so it's there in a chat opened later too (src/state/chats.ts rowsToItems).

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { afterAll, beforeAll, expect, inject, it } from 'vitest'
import { startGateway, stopGateway } from '@/hermes/gateway'
import { getChat, leaveChat, openChat, wireChats } from '@/state/chats'
import { agentName, api, connect, GATEWAY, newChat, q, removeAgent, turn, type Socket } from './client'
import { toolsTag } from './fake-model'
import { olderThan } from '../../shared/native-app.ts'

/** A Hermes whose gateway keeps its chats, of this version or newer. */
const since = (version: string) => GATEWAY && !olderThan(inject('hermes').version, version)

// The chat is made on one connection, and opened the way the app does on another.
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

/** What a chat shows after your message. */
const shown = (stored: string) =>
  getChat(stored)!
    .items.slice(1)
    .map((i) => (i.kind === 'assistant' ? i.text : i.kind === 'tool' ? `${i.name}, ${i.status}` : i.kind))

type Row = { role: string; content: string; display_kind: string | null; display_metadata: Record<string, unknown> | null; tool_calls?: unknown[] | null }
/** The rows the agent called something in, as Hermes saved them. */
const callRows = async (stored: string, agent = 'default') =>
  (await api.get<{ messages: Row[] }>(`/api/sessions/${stored}/messages?${q(agent)}&order=latest&limit=500`)).messages.filter((r) => r.tool_calls?.length)

/** How many of `type` came live. */
const count = (runtime: string, type: string) => socket.of(runtime).filter((e) => e.type === type).length

/** An agent of its own for a test, since it changes how the agent replies. */
async function withAgent(what: string, run: (agent: string) => Promise<void>) {
  const agent = agentName(what)
  await socket.request('profiles.create', { name: agent, share_auth: true }, 120_000)
  try {
    await run(agent)
  } finally {
    await removeAgent(agent)
  }
}

const inHermes = (...args: string[]) => promisify(execFile)('docker', ['exec', '-u', 'hermes', inject('hermes').container, ...args])
/** A plugin that takes something out of every reply before anyone sees it. */
const redactor = {
  'plugin.yaml': 'name: contract-redact\nversion: 1.0.0\ndescription: Takes a word out of replies.\nprovides_hooks:\n  - transform_llm_output\n',
  '__init__.py': [
    'def register(ctx):',
    '    def redact(response_text="", **_):',
    '        return response_text.replace("done", "redacted")',
    '    ctx.register_hook("transform_llm_output", redact, hold_stream=True)',
    '',
  ].join('\n'),
}

it('shows the steps of a reply a plugin went over first', () =>
  withAgent('held', async (agent) => {
    const dir = `/opt/data/profiles/${agent}/plugins/contract-redact`
    for (const [file, text] of Object.entries(redactor)) await inHermes('sh', '-c', `mkdir -p ${dir} && printf '%s' "$0" > ${dir}/${file}`, text)
    await socket.request('plugins.manage', { action: 'toggle', key: 'contract-redact', enable: true, profile: agent })

    const { runtime, stored } = await newChat(socket, agent)
    await turn(socket, runtime, 'Look [[think: Where was it?]] [[tool: terminal {"command":"echo found"}]] [[aside: Let me look.]]', agent)
    // Live, it was what the agent thought, the step and the reply, and none of what was written beside the step.
    expect(['reasoning.delta', 'tool.complete', 'message.delta'].map((type) => count(runtime, type) > 0)).toEqual([true, true, false])
    expect(await callRows(stored, agent)).toMatchObject([{ content: 'Let me look.', display_kind: 'hidden' }])

    await openChat(stored, agent)
    expect(shown(stored)).toEqual(['thinking', 'terminal, done', 'thinking', '[[tool redacted]]'])
    leaveChat(stored)
  }))

// (Before 1.0.7, Hermes didn't hide them.)
it.runIf(since('1.0.7'))('shows the steps of a wake the agent had nothing to say about, while it’s at work and after', async () => {
  const { runtime, stored } = await newChat(socket)
  // The wake quotes the command, which is what the woken agent goes by.
  const command = 'sleep 1 # [[tool: terminal {"command":"sleep 4"}]] [[aside: Let me look.]] [[silent]]'
  await turn(socket, runtime, `Keep an eye on it ${toolsTag([{ name: 'terminal', args: { command, background: true, notify_on_complete: true } }])}`)
  await socket.until('the woken agent at work', () => socket.of(runtime).filter((e) => e.type === 'tool.start').at(1))
  // Hidden until Hermes knows whether the agent said anything.
  expect((await callRows(stored)).at(-1)).toMatchObject({ content: 'Let me look.', display_kind: 'hidden' })
  await openChat(stored, 'default')
  const asked = ['terminal, done', '[[tools done]]', 'wake']
  expect(shown(stored)).toEqual([...asked, 'terminal, running'])

  await socket.until('the woken turn to finish', () => socket.of(runtime).filter((e) => e.type === 'message.complete').at(1))
  await expect.poll(() => shown(stored)).toEqual([...asked, 'terminal, done'])
  leaveChat(stored)
  await openChat(stored, 'default')
  expect(shown(stored)).toEqual([...asked, 'terminal, done'])
  leaveChat(stored)
})

// (Before 1.1.1, Hermes doesn't name the label the muted agent goes by here.)
it.runIf(since('1.1.1'))('shows nothing of a turn Hermes muted, which showed nothing live either', () =>
  withAgent('muted', async (agent) => {
    await api.put(`/api/config?${q(agent)}`, { config: { display: { suppress_warning_notifications: true } } })
    const { runtime, stored } = await newChat(socket, agent)
    // One helper fails ahead of the other. Hermes tells the agent, naming the helper's label, which it goes by.
    const tasks = [
      { goal: 'Look this up first [[fail]]', key: '[[tool: terminal {"command":"echo muted"}]]' },
      { goal: 'Take your time over it [[slow: 1500]] [[say: one two three four five six seven eight nine ten]]' },
    ]
    await turn(socket, runtime, `Send helpers ${toolsTag([{ name: 'delegate_task', args: { tasks } }])}`, agent)
    await socket.until('the muted turn to finish', () => socket.of(runtime).filter((e) => e.type === 'message.complete').at(1))
    // (The one step that came live is sending the helpers.)
    expect(count(runtime, 'tool.complete')).toBe(1)
    expect((await callRows(stored, agent)).slice(1)).toMatchObject([{ display_kind: 'hidden', display_metadata: { notification_category: 'diagnostic' } }])

    await openChat(stored, agent)
    expect(shown(stored)).toEqual(['helper', 'helper', '[[tools done]]'])
    leaveChat(stored)
  }))
