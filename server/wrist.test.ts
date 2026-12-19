import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { startServer } from './app.ts'
import { firstTarget, instance } from './connection.ts'
import * as sockets from './socket.ts'
import { recent, sendFromWrist, stopWrist } from './wrist.ts'

afterEach(() => {
  stopWrist()
  vi.restoreAllMocks()
})

const agent = { name: 'default', is_default: true, display_name: 'Scout', ui_meta: { murmur: { hue: 192 } } }

it('reads just the newest four conversations, including the main chat, with plain replies and live state', async () => {
  const sessions = [
    { id: 'archive', last_active: 30, archived: true },
    { id: 'group', title: 'Group: Trip', last_active: 29 },
    { id: 'run', source: 'cron', last_active: 28 },
    ...[1, 2, 3, 4].map(n => ({ id: String(n), title: 'Walk ' + n, last_active: n })),
  ]
  const messages = [
    { role: 'assistant', content: '**Meet** at six.' },
    { role: 'assistant', content: 'Private', display_kind: 'hidden' },
    { role: 'assistant', content: 'Looking', tool_calls: [{}] },
    { role: 'user', content: 'Where?' },
  ]
  const paths: string[] = []
  const read = async <T>(path: string) => {
    paths.push(path)
    return (path.includes('/messages?') ? { messages: [...messages] } : { sessions }) as T
  }
  const result = await recent({
    read,
    peek: async () => [{ sessions: [{ id: 'r', session_key: '3', status: 'waiting' }] }],
  }, { ...agent, canonical_session: { id: 'main', last_active: 5 } })
  expect(paths).toHaveLength(5)
  expect(result.state).toBe('waiting')
  expect(result.chats.map(c => c.id)).toEqual(['main', '4', '3', '2'])
  expect(result.chats[0]).toMatchObject({ title: 'Main chat', reply: 'Meet at six.', state: 'idle' })
  expect(result.chats[2].state).toBe('waiting')
})

it('keeps a longer reading for the watch and never claims idle on a missing reading', async () => {
  const messages = [{ role: 'assistant', content: 'A quiet walk. '.repeat(100) }]
  const home = await recent({
    read: async <T>(path: string) => (path.includes('/messages?') ? { messages } : { sessions: [{ id: 'a' }] }) as T,
    peek: async () => [null],
  }, agent)
  expect(home.state).toBe('unknown')
  expect(home.chats[0].reply).toMatch(/^A quiet walk.{800,900}…$/)
})

it('pins a new chat to the agent shown, accepts an early completion and rejects an old destination', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wrist-'))
  const server = await startServer({ port: 0, host: '127.0.0.1', dataDir: dir, env: { HERMES_URL: 'http://localhost:1' } })
  try {
    const target = instance(firstTarget())
    const peek = vi.spyOn(target, 'peek').mockImplementation(async ([[method]]) =>
      [method === 'profiles.list' ? { profiles: [{ name: 'another' }, agent] } : { sessions: [] }])
    vi.spyOn(target, 'read').mockResolvedValue({ sessions: [] })
    const close = vi.fn()
    const calls: string[] = []
    vi.spyOn(sockets, 'openSocket').mockImplementation((_, handlers) => {
      queueMicrotask(() => handlers?.onOpen?.())
      return {
        close,
        call: async <T>(method: string, params?: Record<string, unknown>) => {
          calls.push(method)
          if (method === 'session.create') return { session_id: 'live', stored_session_id: 'saved' } as T
          expect(params).toEqual({ session_id: 'live', profile: 'default', text: 'Hello' })
          handlers?.onEvent?.({ type: 'message.complete', session_id: 'live' })
          return { status: 'streaming' } as T
        },
      }
    })
    const url = server.url + '/murmur/wrist'
    const { home } = await (await fetch(url)).json() as { home: { destination: string } }
    expect(home).toMatchObject({ name: 'Scout', hue: 192, seed: agent.name })
    const post = (destination: string, text = 'Hello', origin = server.url) => fetch(url, {
      method: 'POST', body: JSON.stringify({ destination, text }), headers: { origin, 'content-type': 'application/json' },
    })
    expect((await post('stale')).status).toBe(409)
    expect((await post(home.destination, '  ')).status).toBe(400)
    expect((await post(home.destination, 'x', 'https://elsewhere.example')).status).toBe(403)
    expect(calls).toEqual([])
    expect(await (await post(home.destination)).json()).toEqual({ sent: 'saved' })
    expect(calls).toEqual(['session.create', 'prompt.submit'])
    expect(close).toHaveBeenCalledOnce()
    peek.mockResolvedValue([{ profiles: [] }])
    expect(await (await fetch(url)).json()).toEqual({ problem: 'noAgent' })
    expect(await sendFromWrist(target, 'default', 'Hello', () => false)).toBeUndefined()
    expect(calls).toHaveLength(2)
  } finally {
    await server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
