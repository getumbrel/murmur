import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { startServer, type RunningServer } from './app.ts'
import { firstTarget, instance } from './connection.ts'
import * as sockets from './socket.ts'

let server: RunningServer
let dir: string
afterEach(async () => {
  await server?.close()
  vi.restoreAllMocks()
  if (dir) rmSync(dir, { recursive: true, force: true })
})

/** A Hermes with one chat in a project, as each `session.resume` in turn finds it. */
async function setup(looks: { running: boolean; pending?: { status: string }[] }[]) {
  dir = mkdtempSync(join(tmpdir(), 'side-chats-'))
  server = await startServer({ port: 0, host: '127.0.0.1', dataDir: dir, env: { HERMES_URL: 'http://localhost:1' } })
  const hermes = instance(firstTarget())
  const rows = [
    { role: 'user', content: 'Hi' },
    { role: 'assistant', content: 'Hello.' },
  ]
  vi.spyOn(hermes, 'read').mockImplementation(async <T>() => ({ messages: rows }) as T)
  vi.spyOn(hermes, 'readTagged').mockResolvedValue(null)
  const looked = vi.fn()
  const created: unknown[] = []
  let handlers: NonNullable<Parameters<typeof sockets.openSocket>[1]>
  vi.spyOn(sockets, 'openSocket').mockImplementation((_, callbacks) => {
    handlers = callbacks!
    queueMicrotask(() => handlers.onOpen?.())
    return { close: vi.fn(), call: async <T>(method: string, params?: Record<string, unknown>) => {
      if (method === 'session.resume') {
        looked()
        return (looks.length > 1 ? looks.shift() : looks[0]) as T
      }
      if (method === 'session.create') created.push(params)
      return { session_id: 'side', stored_session_id: 'side', message_count: 0 } as T
    } }
  })
  const place = { agent: 'scout', project: 'p1', name: 'Launch', folder: '/launch', mates: ['scout'], chat: 'main' }
  const follow = async () => {
    const response = await fetch(server.url + '/murmur/side-chats', {
      method: 'POST', headers: { origin: server.url, 'content-type': 'application/json' }, body: JSON.stringify(place),
    })
    expect(response.status).toBe(200)
    await vi.waitFor(() => expect(looked).toHaveBeenCalled())
  }
  const reply = () => rows.push({ role: 'user', content: 'Plan it' }, { role: 'assistant', content: 'On it.\n::chat{title="Press list" brief="Find who to write to"}' })
  const end = (status = 'complete') => handlers.onEvent?.({ type: 'message.complete', session_id: 'main', payload: { status } })
  return { follow, reply, rows, end, created }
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
