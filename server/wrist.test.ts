import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { startServer } from './app.ts'
import { firstTarget, instance } from './connection.ts'
import * as sockets from './socket.ts'
import { onWrist, recent, sendFromWrist, stopWrist } from './wrist.ts'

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
    { id: 'main', title: 'Bot Chat', last_active: 5 },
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
  }, { ...agent, canonical_session: { id: 'root', resolved_id: 'main', last_active: 5 } })
  expect(paths).toHaveLength(5)
  expect(result.state).toBe('waiting')
  expect(result.chats.map(c => c.id)).toEqual(['main', '4', '3', '2'])
  expect(result.chats[0]).toMatchObject({ title: 'Main chat', reply: 'Meet at six.', state: 'idle' })
  expect(result.chats[2].state).toBe('waiting')
})

it('reads the reply Hermes put its summary in as the agent’s, though it’s saved as yours', async () => {
  const messages = [
    { id: 2, role: 'assistant', content: 'Hello!' },
    { id: 12, role: 'user', content: '[PRIOR CONTEXT…', display_content: 'Meet at six.', finish_reason: 'stop', _compressed_summary: true },
  ]
  const read = async <T>(path: string) => (path.includes('/messages?') ? { messages } : { sessions: [{ id: 'walk', last_active: 1 }] }) as T
  const { chats } = await recent({ read, peek: async () => [{ sessions: [] }] }, agent)
  expect(chats).toMatchObject([{ reply: 'Meet at six.', replyTo: '12' }])
})

it('counts work beyond the four shown chats without counting another agent’s turns', async () => {
  const sessions = [5, 4, 3, 2, 1].map(n => ({ id: String(n), last_active: n }))
  const active = [
    { id: 'r1', session_key: '1', status: 'working' },
    { id: 'r2', session_key: 'other', status: 'waiting' },
  ]
  const hermes = {
    read: async <T>(path: string) => (path.includes('/messages?') ? { messages: [] }
      : path.includes('/sessions?') ? { sessions } : path === '/api/sessions/old?profile=default' ? { id: 'old' } : null) as T,
    peek: async () => [{ sessions: active }],
  }
  const home = await recent(hermes, agent)
  expect(home.chats.map(c => c.id)).toEqual(['5', '4', '3', '2'])
  expect(home.state).toBe('working')
  active.push({ id: 'r3', session_key: 'old', status: 'waiting' })
  expect((await recent(hermes, agent)).state).toBe('waiting')
})

it('bounds open sends and releases a slot on an error from the same session', async () => {
  const close = vi.fn()
  const events: ((event: sockets.HermesEvent) => void)[] = []
  const open = vi.spyOn(sockets, 'openSocket').mockImplementation((_, handlers) => {
    events.push(handlers!.onEvent!)
    queueMicrotask(() => handlers?.onOpen?.())
    return {
      close,
      call: async <T>(method: string) => (method === 'session.create'
        ? { session_id: 'live', stored_session_id: 'saved' } : { status: 'streaming' }) as T,
    }
  })
  const send = () => sendFromWrist({} as ReturnType<typeof instance>, 'default', 'Hello', () => true)
  for (let i = 0; i < 8; i++) expect(await send()).toBe('saved')
  events[0]({ type: 'error', session_id: 'other' })
  expect(close).not.toHaveBeenCalled()
  expect(await send()).toBeUndefined()
  expect(open).toHaveBeenCalledTimes(8)
  events[0]({ type: 'error', session_id: 'live' })
  expect(close).toHaveBeenCalledOnce()
  expect(await send()).toBe('saved')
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
          expect(onWrist('env', { tag: 'murmur:chat:saved', href: '/chat/default/saved', title: 'Scout', body: 'Hello', from: ['default'] })).toBe(true)
          handlers?.onEvent?.({ type: 'message.complete', session_id: 'live' })
          return { status: 'streaming' } as T
        },
      }
    })
    const url = server.url + '/murmur/wrist'
    const { home } = await (await fetch(url)).json() as { home: { destination: string } }
    expect(home).toMatchObject({ name: 'Scout', hue: 192, seed: agent.name })
    const post = (destination: string, text = 'Hello', origin = server.url) => fetch(url, {
      method: 'POST', body: JSON.stringify({ destination, text, wrist: 'watch' }), headers: { origin, 'content-type': 'application/json' },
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

it.each(['legacy', 'gateway'] as const)('continues a saved chat once on the %s, even across a reconnect or a lost receipt', async model => {
  const hermes = {} as ReturnType<typeof instance>
  hermes.peek = async () => [{ profiles: [agent] }]
  const reply = { chat: 'saved', after: '12' }
  const live = model === 'gateway' ? 'saved' : 'runtime'
  const calls: [string, unknown][] = []
  const close = vi.fn()
  let reopen: (() => void) | undefined
  vi.spyOn(sockets, 'openSocket').mockImplementation((_, handlers) => {
    reopen = handlers?.onOpen
    queueMicrotask(() => handlers?.onOpen?.())
    return { close, model, call: async <T>(method: string, params?: Record<string, unknown>) => {
      calls.push([method, params])
      if (method === 'session.resume') return (model === 'gateway'
        ? { session_id: live, stored_session_id: 'saved', running: false }
        : { session_id: live, session_key: 'saved', status: 'idle' }) as T
      return { status: 'streaming' } as T
    } }
  })
  const send = () => sendFromWrist(hermes, 'default', 'Again', () => true, reply)
  expect(await send()).toBe('saved')
  reopen?.()
  expect(close).toHaveBeenCalledOnce()
  expect(await send()).toBeUndefined()
  expect(calls.slice(0, 2)).toEqual([
    ['session.resume', { session_id: 'saved', profile: 'default', source: 'desktop', omit_messages: true, lazy: true }],
    ['prompt.submit', { session_id: live, profile: 'default', text: 'Again' }],
  ])
  expect(calls.filter(([method]) => method === 'prompt.submit')).toHaveLength(1)
})

it('never submits when resume finds work, a question, a different chat or a different agent', async () => {
  const call = vi.fn()
  vi.spyOn(sockets, 'openSocket').mockImplementation((_, handlers) => {
    queueMicrotask(() => handlers?.onOpen?.())
    return { model: 'gateway', close: vi.fn(), call }
  })
  for (const change of [
    { session_id: 'other' }, { stored_session_id: 'other' }, { info: { profile_name: 'other' } },
    { running: true }, { status: 'starting' }, { prompts: [{}] }, { pending_approval: {} },
  ]) {
    call.mockResolvedValue({ session_id: 'saved', ...change })
    expect(await sendFromWrist({} as ReturnType<typeof instance>, 'default', 'Hello', () => true,
      { chat: 'saved', after: '12' })).toBeUndefined()
  }
  expect(call.mock.calls.every(([method]) => method === 'session.resume')).toBe(true)
})

it('checks the main agent’s reading again before replying, including its main chat', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wrist-'))
  const server = await startServer({ port: 0, host: '127.0.0.1', dataDir: dir, env: { HERMES_URL: 'http://localhost:1' } })
  try {
    const target = instance(firstTarget())
    const sessions = [
      { id: 'other', profile: 'other' }, { id: 'group', title: 'Group: Walk' }, { id: 'room', source: 'bot_room' },
      { id: 'run', source: 'cron' }, { id: 'old', archived: true }, { id: 'call', source: 'desktop' },
    ]
    let active: object | null = { sessions: [] }
    const profile = { ...agent, canonical_session: { id: 'root', resolved_id: 'main' } }
    vi.spyOn(target, 'peek').mockImplementation(async ([[method]]) =>
      [method === 'profiles.list' ? { profiles: [profile] } : active])
    const messages = [{ id: 12, role: 'assistant', content: 'By the lake.' }]
    let detail = { id: 'older', profile: 'default', hidden: false }
    vi.spyOn(target, 'read').mockImplementation(async <T>(path: string) =>
      (path.includes('/messages?') ? { messages } : path === '/api/sessions/older?profile=default' ? detail : { sessions }) as T)
    const open = vi.spyOn(sockets, 'openSocket').mockImplementation((_, handlers) => {
      queueMicrotask(() => handlers?.onOpen?.())
      return { close: vi.fn(), model: 'gateway', call: async <T>(method: string, params?: Record<string, unknown>) =>
        (method === 'session.resume' ? { session_id: params?.session_id } : { status: 'started' }) as T }
    })
    const url = server.url + '/murmur/wrist'
    const { home } = await (await fetch(url)).json() as { home: { destination: string; chats: object[] } }
    expect(home.chats).toEqual(['call', 'main'].map(id => expect.objectContaining({ id, replyTo: '12' })))
    const post = (body: object, origin = server.url) => fetch(url, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ destination: home.destination, chat: 'call', after: '12', reply: 'Again', ...body }),
    })
    const view = (only: string, extra = {}) => fetch(url, {
      method: 'POST', headers: { origin: server.url, 'content-type': 'application/json' },
      body: JSON.stringify({ only, hermes: 'env', profile: 'default', wrist: 'one', ...extra }),
    })
    expect(await (await view('older')).json()).toMatchObject({ home: { chats: [{ id: 'older', replyTo: '12' }] } })
    for (const only of ['other', 'group', 'room', 'run', 'old', 'root', 'missing', '..', 'a/b'])
      expect((await view(only)).status).toBe(409)
    for (const extra of [{ profile: 'other' }, { hermes: 'other' }]) expect((await view('call', extra)).status).toBe(409)
    const saved = detail
    for (const change of [{ id: 'wrong' }, { profile: 'another' }, { profile: '' }, { hidden: true }, { archived: true }, { source: 'cron' }]) {
      detail = { ...saved, ...change }
      expect((await view('older')).status).toBe(409)
      expect((await post({ chat: 'older' })).status).toBe(409)
    }
    detail = saved
    for (const chat of ['other', 'group', 'room', 'run', 'old', 'root', 'missing']) expect((await post({ chat })).status).toBe(409)
    for (const body of [{ chat: '' }, { chat: null }, { text: 'New' }, { reply: ' ' }, { reply: '🙂'.repeat(1025) }])
      expect((await post(body)).status).toBe(400)
    expect((await post({ destination: 'other' })).status).toBe(409)
    expect((await post({}, 'https://elsewhere.example')).status).toBe(403)
    expect((await post({ after: '11' })).status).toBe(409)
    for (active of [null, { partial: true, sessions: [] }, ...['working', 'waiting'].map(status =>
      ({ sessions: [{ id: 'live', session_key: 'call', status }] }))])
      expect(await (await post({})).json()).toEqual({ problem: 'chatChanged' })
    active = { sessions: [] }
    messages.push({ id: 13, role: 'user', content: 'Before you go' })
    expect((await post({})).status).toBe(409)
    messages.pop()
    expect(open).not.toHaveBeenCalled()
    for (const chat of ['call', 'main', 'older']) expect(await (await post({ chat })).json()).toEqual({ sent: chat })
    expect((await post({})).status).toBe(409)
  } finally {
    await server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
