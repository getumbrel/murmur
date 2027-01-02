import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { startServer, type RunningServer } from './app.ts'
import { instance, firstTarget } from './connection.ts'
import * as sockets from './socket.ts'
import { compact, recording } from './wrist-audio.ts'
import { onWrist } from './wrist.ts'

let server: RunningServer
let dir: string
afterEach(async () => {
  await server?.close()
  vi.restoreAllMocks()
  if (dir) rmSync(dir, { recursive: true, force: true })
})

async function setup(gated = false) {
  dir = mkdtempSync(join(tmpdir(), 'wrist-call-'))
  server = await startServer({ port: 0, host: '127.0.0.1', dataDir: dir,
    env: { HERMES_URL: 'http://localhost:1', ...(gated && { MURMUR_PASSWORD: 'required' }) } })
  const hermes = instance(firstTarget())
  const url = server.url + '/murmur/wrist'
  const agent = { name: 'scout', is_default: true }
  const settings = { ready: true, text: 'Where?', answer: 'By the lake.', approval: false, receipt: 'streaming', capabilityError: 0 }
  const peek = vi.spyOn(hermes, 'peek').mockImplementation(async ([[method]]) =>
    [method === 'profiles.list' ? { profiles: [agent] } : { sessions: [] }])
  vi.spyOn(hermes, 'read').mockImplementation(async <T>(path: string) =>
    (path.includes('/toolsets/') ? { providers: [{ name: 'own', is_active: true, status: settings.ready ? 'ready' : 'needs_setup' }] }
      : { sessions: [] }) as T)
  const input: Buffer[] = []
  const spoken: string[] = []
  const clip = Buffer.alloc(62_000, 123)
  const send = vi.spyOn(hermes, 'send').mockImplementation(async (_, path, body) => {
    if (path === '/api/audio/transcribe?profile=scout&purpose=conversation') {
      const { data_url, mime_type } = body as Record<string, string>
      expect(mime_type).toBe('audio/wav')
      input.push(Buffer.from(data_url.split(',')[1], 'base64'))
      return { status: 200, body: { transcript: settings.text } }
    }
    expect(path).toBe('/api/audio/speak?profile=scout')
    spoken.push((body as { text: string }).text)
    return { status: 200, body: { data_url: 'data:audio/mpeg;base64,' + clip.toString('base64') } }
  })
  let handlers: NonNullable<Parameters<typeof sockets.openSocket>[1]>
  const close = vi.fn()
  const submitted: unknown[] = []
  const open = vi.spyOn(sockets, 'openSocket').mockImplementation((_, callbacks) => {
    handlers = callbacks!
    queueMicrotask(() => handlers.onOpen?.())
    return { close, model: 'legacy', call: async <T>(method: string, params?: Record<string, unknown>) => {
      if (method === 'client.capabilities') {
        expect(params).toEqual({ server_requests: true })
        if (settings.capabilityError) throw new sockets.RpcError(settings.capabilityError, 'Unavailable')
        return {} as T
      }
      if (method === 'session.create') return { session_id: 'live', stored_session_id: 'saved' } as T
      expect(method).toBe('prompt.submit')
      submitted.push(params)
      handlers.onEvent?.({ type: 'message.complete', session_id: 'other', payload: { text: 'Other chat' } })
      if (settings.approval) handlers.onQuestion?.('live')
      else if (settings.answer) handlers.onEvent?.({ type: 'message.complete', session_id: 'live', payload: { text: settings.answer } })
      else handlers.onEvent?.({ type: 'tool.start', session_id: 'live', payload: { name: 'web_search', args: { private: 'private' } } })
      return { status: settings.receipt } as T
    } }
  })
  const home = async () => (await (await fetch(url)).json() as { home?: { destination: string; canCall?: boolean } }).home
  const destination = (await home())?.destination
  const post = (data: object, cookie = '', origin = server.url) => fetch(url + '/call', {
    method: 'POST', headers: { origin, cookie, 'content-type': 'application/json' }, body: JSON.stringify({ destination, ...data }),
  })
  const ask = async (data: object) => {
    const response = await post(data)
    expect(response.status).toBe(200)
    return await response.json() as { id: string; audio: string; state: string }
  }
  const start = async () => (await ask({ action: 'start' })).id
  return { agent, settings, home, post, ask, start, submitted, close, open, spoken, send, peek, input, clip, event: () => handlers }
}

const audio = { action: 'audio', turn: 1, part: 0, audio: '////', last: true }

it('resumes a lost start and part receipts without a second turn, silencing only the live saved chat', async () => {
  const { ask, input, submitted } = await setup()
  const note = { tag: 'murmur:chat:saved', href: '/chat/scout/saved', title: 'Scout', body: 'Yes', from: ['scout'] }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const start = { action: 'start', start: 'one' }
    const { id } = await ask(start)
    expect((await ask(start)).id).toBe(id)
    expect(onWrist('env', note)).toBe(false)
    const first = { ...audio, id, last: false, audio: Buffer.alloc(60_000).toString('base64') }
    await ask(first)
    vi.advanceTimersByTime(43_000)
    await ask(first)
    const last = { ...audio, id, part: 1 }
    expect(await ask(last)).toMatchObject({ state: 'speaking', chat: 'saved' })
    vi.advanceTimersByTime(41_000)
    expect(await ask(last)).toMatchObject({ state: 'speaking' })
    const read = { action: 'read', id, turn: 1, part: 1 }
    expect(await ask(read)).toEqual(await ask(read))
    expect(submitted).toHaveLength(1)
    expect(input).toHaveLength(1)
    expect(onWrist('env', note)).toBe(true)
    expect(onWrist('other', note)).toBe(false)
    expect(onWrist('env', { ...note, href: '/chat/other/saved' })).toBe(false)
    expect(onWrist('env', { ...note, tag: 'murmur:chat:live', href: '/chat/scout/live' })).toBe(false)
    await ask({ action: 'end', id })
    expect(onWrist('env', note)).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})

it('requires a signed-in Murmur', async () => {
  const { post } = await setup(true)
  expect((await post({ action: 'start' })).status).toBe(401)
})

it('only offers the active pair and checks again at pickup, with the original destination and sign-in', async () => {
  const { settings, home, post, start, open } = await setup()
  expect((await home())?.canCall).toBe(true)
  expect((await post({ action: 'start' }, '', 'https://elsewhere.example')).status).toBe(403)
  expect((await post({ action: 'start', destination: 'changed' })).status).toBe(409)
  const id = await start()
  expect((await post({ ...audio, id }, 'murmur_session=other')).status).toBe(409)
  expect((await post({ ...audio, id, destination: 'other' })).status).toBe(409)
  settings.ready = false
  expect(await home()).not.toHaveProperty('canCall')
  expect(await (await post({ action: 'start' })).json()).toEqual({ problem: 'noVoice' })
  expect(open).not.toHaveBeenCalled()
})

it('assembles ordered audio once, fetches a long answer by part and keeps one ordinary chat through goodbye', async () => {
  const { ask, start, post, open, input, clip, submitted, settings, spoken, close } = await setup()
  const id = await start()
  const first = { ...audio, id, last: false, audio: Buffer.alloc(60_000, 128).toString('base64') }
  const final = { ...audio, id, part: 1 }
  for (const bad of [final, { ...first, part: -1 }, { ...first, audio: 'bad' }, { ...first, audio: 'a'.repeat(90_000) }])
    expect((await post(bad)).status).toBe(400)
  await ask(first)
  await ask(first)
  const [reply] = await Promise.all([ask(final), ask(final)])
  expect(input).toHaveLength(1)
  expect(input[0].toString('ascii', 0, 4)).toBe('RIFF')
  expect(input[0].length).toBe(44 + 60_003 * 2)
  expect(input[0].readInt16LE(44)).toBe(32124)
  expect(reply).toMatchObject({ state: 'speaking', bye: false, last: false })
  const tail = await ask({ action: 'read', id, turn: 1, part: 1 })
  expect(tail).toMatchObject({ last: true })
  expect(Buffer.concat([Buffer.from(reply.audio, 'base64'), Buffer.from(tail.audio, 'base64')]).equals(clip)).toBe(true)
  settings.text = 'Bye'
  settings.answer = '**See you!**\n::hangup'
  expect(await ask({ ...audio, turn: 2, id })).toMatchObject({ bye: true })
  expect(spoken).toEqual(['By the lake.', 'See you!'])
  expect(open).toHaveBeenCalledOnce()
  expect(submitted).toEqual(['Where?', 'Bye'].map(text => expect.objectContaining({
    session_id: 'live', profile: 'scout', voice_turn: true, surface: 'voice-live', voice_context: expect.stringContaining('::hangup'), text,
  })))
  expect((await post({ ...audio, id, turn: 3 })).status).toBe(400)
  await ask({ action: 'end', id })
  expect(close).toHaveBeenCalledOnce()
  expect((await post(final)).status).toBe(409)
})

it('ignores silence, shows only the current step, and sends a question to the phone', async () => {
  const { ask, start, settings, event, submitted, spoken } = await setup()
  const id = await start()
  settings.text = ' '
  expect(await ask({ ...audio, id })).toMatchObject({ state: 'listening' })
  expect(submitted).toHaveLength(0)
  settings.text = 'Find it'
  settings.answer = ''
  expect(await ask({ ...audio, turn: 2, id })).toMatchObject({ state: 'thinking', step: 'Searching the web' })
  event().onQuestion?.('live')
  await vi.waitFor(() => expect(spoken).toEqual(['Open Murmur on your iPhone to answer.']))
  expect(await ask({ action: 'read', id, turn: 2, part: 0 })).toMatchObject({ question: true, state: 'speaking' })
  expect(submitted).toHaveLength(1)
})

it('waits for the gateway to start a queued turn and speaks its answer once', async () => {
  const { ask, start, settings, event, submitted, spoken } = await setup()
  settings.receipt = 'queued'
  settings.answer = ''
  const id = await start()
  await ask({ ...audio, id })
  expect(await ask({ action: 'read', id, turn: 1, part: 0 })).toMatchObject({ state: 'thinking' })
  event().onEvent?.({ type: 'message.complete', session_id: 'live', payload: { status: 'complete', text: 'Right here.' } })
  expect(await ask({ action: 'read', id, turn: 1, part: 0 })).toMatchObject({ state: 'speaking' })
  expect(spoken).toEqual(['Right here.'])
  expect(submitted).toHaveLength(1)
})

it('sends nothing to a dashboard that wouldn’t bring the agent’s questions back', async () => {
  const { settings, start, ask, submitted } = await setup()
  settings.capabilityError = -32603
  expect((await ask({ ...audio, id: await start() })).state).toBe('failed')
  expect(submitted).toHaveLength(0)
})

it('keeps interim words out of a reply built from deltas', async () => {
  const { settings, start, ask, event, spoken } = await setup()
  settings.answer = ''
  await ask({ ...audio, id: await start() })
  const say = (type: string, text?: string) => event().onEvent?.({ type, session_id: 'live', payload: { text } })
  say('message.delta', 'Looking. ')
  say('message.interim', 'Looking.')
  say('message.delta', 'Here.')
  say('message.complete')
  expect(spoken).toEqual(['Here.'])
})

it.each([
  ['says so when the agent had nothing to say', '[SILENT]', 'Nothing to add.'],
  ['says an answer that reads like a marker', 'No reply.', 'No reply.'],
])('%s, not Hermes’s warning about it', async (_, written, said) => {
  const { settings, start, ask, event, spoken } = await setup()
  settings.answer = ''
  await ask({ ...audio, id: await start() })
  event().onEvent?.({ type: 'message.delta', session_id: 'live', payload: { text: written } })
  event().onEvent?.({ type: 'message.complete', session_id: 'live', payload: { status: 'complete', text: '⚠️ The model returned only a silence marker.' } })
  expect(spoken).toEqual([said])
})

it.each(['message.interim', 'tool.start'])('says what it told you beside a step, where it had nothing to add after (%s)', async (type) => {
  const { settings, start, ask, event, spoken } = await setup()
  settings.answer = ''
  await ask({ ...audio, id: await start() })
  const say = (type: string, text?: string) => event().onEvent?.({ type, session_id: 'live', payload: { text } })
  say('message.delta', 'It’s up.')
  say(type)
  say('message.delta', '\n\n[SILENT]')
  say('message.complete', '⚠️ The model returned only a silence marker.')
  expect(spoken).toEqual(['It’s up.'])
})

it('keeps a failed turn readable if the agent check finishes after the deadline', async () => {
  const { start, ask, peek, agent, submitted } = await setup()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const id = await start()
    const same = [{ profiles: [agent] }]
    let finish!: () => void
    peek.mockResolvedValueOnce(same).mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve(same)
    }))
    const pending = ask({ ...audio, id })
    await vi.waitFor(() => expect(finish).toBeDefined())
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(45_000)
      await ask({ action: 'read', id })
    }
    await pending
    finish()
    expect((await ask({ action: 'read', id })).state).toBe('failed')
    expect(submitted).toHaveLength(0)
  } finally {
    vi.useRealTimers()
  }
})

it('keeps long replies in the chat and speaks a short lead-in', async () => {
  const { ask, start, settings, spoken } = await setup()
  settings.answer = 'Meet at noon. ' + 'Extra words '.repeat(100)
  expect(await ask({ ...audio, id: await start() })).toMatchObject({ more: true })
  expect(spoken).toEqual(['Meet at noon. You can read the full reply on your iPhone.'])
})

it('keeps a silent goodbye available to the next read without another submission', async () => {
  const { event, ask, start, settings, spoken, submitted, close } = await setup()
  const id = await start()
  settings.answer = ''
  expect(await ask({ ...audio, id })).toMatchObject({ state: 'thinking' })
  event().onEvent?.({ type: 'message.complete', session_id: 'live', payload: { text: '::hangup' } })
  expect(await ask({ action: 'read', id, turn: 1, part: 0 })).toMatchObject({ state: 'ended' })
  expect(await ask({ ...audio, id })).toMatchObject({ state: 'ended' })
  expect(spoken).toEqual([])
  expect(submitted).toHaveLength(1)
  await ask({ action: 'end', id })
  expect(close).toHaveBeenCalledOnce()
})

it('drops an idle call, including an unfinished recording', async () => {
  const { start, ask, post, send } = await setup()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const id = await start()
    await ask({ ...audio, id, last: false, audio: Buffer.alloc(60_000).toString('base64') })
    vi.advanceTimersByTime(56_000)
    expect((await post({ ...audio, id, part: 1 })).status).toBe(409)
    expect(send).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})

it('does not turn a late transcription into a message after End or a change of agent', async () => {
  const { ask, start, send, open, submitted, agent } = await setup()
  const id = await start()
  let finish!: () => void
  send.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ status: 200, body: { transcript: 'Late' } })
  }))
  const pending = ask({ ...audio, id })
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
  await ask({ action: 'end', id })
  finish()
  await pending
  const next = await start()
  agent.name = 'another'
  await ask({ ...audio, id: next })
  expect(open).not.toHaveBeenCalled()
  expect(submitted).toHaveLength(0)
})

it('packs mono PCM speech without changing pitch, even with an odd number of samples', () => {
  const samples = Buffer.from([0, 20, 128, 159, 255])
  const wav = Buffer.from(recording(samples).split(',')[1], 'base64')
  const small = compact(wav)
  expect(small.readUInt16LE(20)).toBe(7)
  expect(small.readUInt32LE(24)).toBe(16_000)
  expect(small.subarray(58, 63)).toEqual(samples)
})
