import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { ChatModel } from '../shared/chat-wire.ts'
import { startServer, type RunningServer } from './app.ts'
import { firstTarget, instance } from './connection.ts'
import { forgetSideChats } from './side-chats.ts'
import * as sockets from './socket.ts'

let server: RunningServer
let dir: string
afterEach(async () => {
  forgetSideChats(firstTarget().id)
  await server?.close()
  vi.restoreAllMocks()
  if (dir) rmSync(dir, { recursive: true, force: true })
})

/** A Hermes with one chat in a project, as each `session.resume` in turn finds it, and what it says of a chat once it's made. */
async function setup(
  looks: { session_id?: string; running: boolean; pending?: { status: string }[] }[],
  { made, kind, ...more }: { made?: { message_count?: number }; kind?: ChatModel; model?: { model: string; provider: string } } = {},
) {
  dir = mkdtempSync(join(tmpdir(), 'side-chats-'))
  server = await startServer({ port: 0, host: '127.0.0.1', dataDir: dir, env: { HERMES_URL: 'http://localhost:1' } })
  const hermes = instance(firstTarget())
  const rows = [
    { role: 'user', content: 'Hi' },
    { role: 'assistant', content: 'Hello.' },
  ]
  vi.spyOn(hermes, 'read').mockImplementation(async <T>() => ({ messages: rows }) as T)
  vi.spyOn(hermes, 'readTagged').mockImplementation(async <T>(path: string) => (made && path.startsWith('/api/sessions/') ? { body: made as T } : null))
  const looked = vi.fn()
  const created: unknown[] = []
  const calls: string[] = []
  let handlers: NonNullable<Parameters<typeof sockets.openSocket>[1]>
  vi.spyOn(sockets, 'openSocket').mockImplementation((_, callbacks) => {
    handlers = callbacks!
    queueMicrotask(() => handlers.onOpen?.())
    return { model: kind, close: vi.fn(), call: async <T>(method: string, params?: Record<string, unknown>) => {
      calls.push(method)
      if (method === 'session.resume') {
        looked()
        return (looks.length > 1 ? looks.shift() : looks[0]) as T
      }
      if (method === 'session.create') created.push(params)
      return { session_id: 'side', stored_session_id: 'side', message_count: 0 } as T
    } }
  })
  const place = { agent: 'scout', project: 'p1', name: 'Launch', folder: '/launch', mates: ['scout'], chat: 'main', ...more }
  const follow = async () => {
    const response = await fetch(server.url + '/murmur/side-chats', {
      method: 'POST', headers: { origin: server.url, 'content-type': 'application/json' }, body: JSON.stringify(place),
    })
    expect(response.status).toBe(200)
    await vi.waitFor(() => expect(looked).toHaveBeenCalled())
  }
  const reply = () => rows.push({ role: 'user', content: 'Plan it' }, { role: 'assistant', content: 'On it.\n::chat{title="Press list" brief="Find who to write to"}' })
  const end = (status = 'complete', session_id = 'main') => handlers.onEvent?.({ type: 'message.complete', session_id, payload: { status } })
  return { follow, reply, rows, end, created, calls }
}

const waiting = { running: false, pending: [{ status: 'queued' }] }

it('waits for the reply to a message Hermes has only just taken', async () => {
  const { follow, reply, end, created } = await setup([waiting])
  await follow()
  await new Promise((done) => setTimeout(done, 50))
  expect(created).toHaveLength(0)
  reply()
  end()
  await vi.waitFor(() => expect(created).toHaveLength(1))
})

it('starts nothing when that reply is stopped', async () => {
  const { follow, reply, end, created } = await setup([waiting])
  await follow()
  reply()
  end('interrupted')
  await new Promise((done) => setTimeout(done, 50))
  expect(created).toHaveLength(0)
})

it('starts from a reply that was over before anyone looked', async () => {
  const { follow, reply, created } = await setup([{ running: false, pending: [] }])
  reply()
  await follow()
  await vi.waitFor(() => expect(created).toHaveLength(1))
})

it('starts what a reply asked for before Hermes told the model something in the middle of it', async () => {
  const { follow, reply, rows, created } = await setup([{ running: false, pending: [] }])
  reply()
  rows.push(
    { role: 'user', content: '[Your active task list was preserved across context compression]\n- [ ] 3. Book the train (pending)\n[End of preserved task list]' },
    { role: 'assistant', content: 'The rest is planned.' },
  )
  await follow()
  await vi.waitFor(() => expect(created).toHaveLength(1))
})

it('hears a reply end under the name its chat goes by while it’s open, where the dashboard keeps the chats', async () => {
  const { follow, reply, end, created } = await setup([{ session_id: 'rt1', running: true }])
  await follow()
  await new Promise((done) => setTimeout(done, 50))
  reply()
  end('complete', 'rt2')
  await new Promise((done) => setTimeout(done, 50))
  expect(created).toHaveLength(0)
  end('complete', 'rt1')
  await vi.waitFor(() => expect(created).toHaveLength(1))
})

it('tells a chat what it’s for once, even if Hermes’s answer to that was lost', async () => {
  const { follow, reply, created, calls } = await setup([{ running: false, pending: [] }], { made: { message_count: 1 } })
  reply()
  await follow()
  await vi.waitFor(() => expect(created).toHaveLength(1))
  await new Promise((done) => setTimeout(done, 50))
  expect(calls).not.toContain('prompt.submit')
})

it.each<[ChatModel, string[]]>([
  ['gateway', []],
  // (It would drop one picked before.)
  ['legacy', ['process.list']],
])('puts a chat on the project’s model before it’s told anything: %s', async (kind, first) => {
  const { follow, reply, calls } = await setup([{ running: false, pending: [] }], { kind, model: { model: 'opus', provider: 'anthropic' } })
  reply()
  await follow()
  await vi.waitFor(() => expect(calls).toContain('prompt.submit'))
  expect(calls.slice(calls.indexOf('session.create'))).toEqual(['session.create', ...first, 'config.set', 'session.title', 'prompt.submit'])
})
