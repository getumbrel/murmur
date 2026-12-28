// A chat, the way src/state/chats.ts holds one: made over the socket, streamed
// as events, read back over REST, and stopped, edited, reacted to, renamed,
// pinned, archived and deleted.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createAskAgain, MARGIN_MS, waitHermes } from '../../server/ask-again.ts'
import { openSocket, type HermesSocket } from '../../server/socket.ts'
import { createWatcher, type Moment } from '../../server/watch.ts'
import { branchChat, clearUnread, ContinueError, copyChat, nameCopy, titleTaken, updateChat } from '@/state/chats'
import { fetchChatRows } from '@/state/agents'
import { askRead, isUnread, useSeen } from '@/state/seen'
import { errandsOf, sentItems, wakeItems, wakeReason } from '@/features/chat/wake'
import { limitLiftsAt, limitWait } from '@/features/chat/errors'
import { agentName, api, connect, fixed, GATEWAY, HERMES, modelRequests, MURMUR, newChat, q, removeAgent, sleep, turn, UMBREL_IMAGE, whenIdle, type Socket } from './client'
import type { GatewayEvent } from '@/hermes/gateway'
import { recoveredQuestion, tookQuestion } from '@/state/ask-again'
import { startMurmur } from './harness'
import { liftsAt } from '../../shared/limits.ts'
import { olderThan } from '../../shared/native-app.ts'
import { holdsSummary, isYours, withoutTasks, yoursOf, type SavedRow } from '../../shared/wake.ts'
import { toolsTag } from './fake-model'

let socket: Socket
beforeAll(async () => {
  socket = await connect()
})
afterAll(() => socket?.close())

type Row = { id: number; role: string; content: string | null; timestamp: number; tool_calls?: unknown[]; tool_call_id?: string; tool_name?: string; display_kind?: string | null; display_metadata?: { reactions?: unknown[] } | null; display_content?: string | null; _compressed_summary?: boolean }

/** A reply longer than the recent messages Hermes keeps word for word as it summarizes. (Words that don't repeat: Hermes cuts a reply that loops.) */
const LONG = Array.from({ length: 30_000 }, (_, n) => ((n * 7919) % 104_729).toString(36)).join(' ')

/** A chat's saved messages, the way the app loads them (oldest first). */
async function history(stored: string, agent = 'default') {
  const res = await api.get<{ messages: Row[] }>(`/api/sessions/${stored}/messages?${q(agent)}&order=latest&limit=500`)
  return [...res.messages].sort((a, b) => a.timestamp - b.timestamp || a.id - b.id)
}

function waitingHermes() {
  return waitHermes({
    socketUrl: async () => new URL('/hermes/api/ws', MURMUR.replace(/^http/, 'ws')),
    send: <T>(_method: string, path: string) => api.call<T>('GET', path),
  })
}

describe('a turn', () => {
  it('makes a chat with a runtime id and a stored id, and the model it uses', async () => {
    const { runtime, stored, created } = await newChat(socket)
    if (GATEWAY) {
      // One id for the chat, live or stored.
      expect(runtime).toMatch(/^local-[0-9a-f]{64}$/)
      expect(stored).toBe(runtime)
    } else {
      expect(runtime).toMatch(/^[0-9a-f]{8}$/)
      expect(stored).toMatch(/^\d{8}_\d{6}_[0-9a-f]+$/)
    }
    expect(created.info).toMatchObject({ model: 'murmur-fake-small' })
  })

  it('names the provider once the chat is live', async () => {
    const { runtime } = await newChat(socket)
    await turn(socket, runtime, 'Hi [[say: Hi]]')
    // (A gateway Hermes also sends a chat's info as its turn is taken in, before it says the model.)
    const info = await socket.until('the chat’s model', () =>
      socket.of(runtime).find((e) => e.type === 'session.info' && (e.payload as { model?: string }).model),
    )
    expect(info.payload).toMatchObject({ model: 'murmur-fake-small', provider: expect.stringContaining('fake'), reasoning_effort: expect.any(String) })
  })

  it('streams the answer, then completes it with usage and the saved row ids', async () => {
    const { runtime } = await newChat(socket)
    const done = await turn(socket, runtime, 'Hi [[say: Hello from the contract suite]]')
    const types = socket.of(runtime).map((e) => e.type)
    expect(types).toContain('message.start')
    expect(types.indexOf('message.start')).toBeLessThan(types.indexOf('message.complete'))
    const streamed = socket.of(runtime).filter((e) => e.type === 'message.delta').map((e) => (e.payload as { text: string }).text).join('')
    expect(streamed).toBe('Hello from the contract suite')
    expect(done.payload).toMatchObject({
      text: 'Hello from the contract suite',
      status: 'complete',
      usage: expect.objectContaining({ context_max: expect.any(Number) }),
      persisted_turn: { user_row_id: expect.any(Number), final_assistant_row_id: expect.any(Number) },
    })
  })

  it('names the chat from the first message, then from the model', async () => {
    const { runtime } = await newChat(socket)
    await turn(socket, runtime, 'Plan a picnic [[say: Sure]]')
    // A gateway Hermes says a chat's name in its info (which chats.ts reads too); the dashboard said it as a title.
    const named = (type: string) => () =>
      socket.of(runtime).find((e) => e.type === type && String((e.payload as { title?: unknown }).title ?? '').startsWith('Contract test'))
    const title = await socket.until('a model-made title', named(GATEWAY ? 'session.info' : 'session.title'))
    expect(title.payload).toMatchObject({ title: expect.stringMatching(/^Contract test/) })
    if (GATEWAY) expect(await socket.request('session.info', { session_id: runtime })).toMatchObject({ title: expect.stringMatching(/^Contract test/) })
    else expect(await socket.request('session.title', { session_id: runtime })).toMatchObject({ title: expect.stringMatching(/^Contract test/) })
  })

  it('saves the turn as rows the app can read back', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'Remember this [[say: Noted]]')
    const rows = await history(stored)
    expect(rows.map((r) => [r.role, r.content])).toEqual([
      ['user', 'Remember this [[say: Noted]]'],
      ['assistant', 'Noted'],
    ])
    expect(rows[0].timestamp * 1000).toBeGreaterThan(Date.now() - 600_000)
  })

  it('shows a tool call as start and complete events, and as rows', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'Run it [[tool: terminal {"command":"echo murmur-contract"}]]')
    const start = socket.of(runtime).find((e) => e.type === 'tool.start')!.payload as Record<string, unknown>
    const complete = socket.of(runtime).find((e) => e.type === 'tool.complete')!.payload as Record<string, unknown>
    expect(start).toMatchObject({ name: 'terminal', tool_id: expect.any(String), args: { command: 'echo murmur-contract' } })
    expect(complete).toMatchObject({ name: 'terminal', tool_id: start.tool_id })
    expect(JSON.stringify(complete.result)).toContain('murmur-contract')

    const rows = await history(stored)
    const call = rows.find((r) => r.role === 'assistant' && r.tool_calls?.length)!
    expect(call.tool_calls![0]).toMatchObject({ function: { name: 'terminal', arguments: expect.stringContaining('murmur-contract') } })
    const callId = (call.tool_calls![0] as { id?: string; call_id?: string }).id ?? (call.tool_calls![0] as { call_id?: string }).call_id
    const result = rows.find((r) => r.role === 'tool')!
    expect(result.tool_call_id).toBe(callId)
    expect(result.content).toContain('murmur-contract')
    expect(rows.at(-1)).toMatchObject({ role: 'assistant', content: '[[tool done]]' })
  })

  it('reports a model that refuses as an error, saved as a failed turn', async () => {
    const { runtime, stored } = await newChat(socket)
    const done = await turn(socket, runtime, 'Hello? [[fail]]')
    expect(done.payload).toMatchObject({ status: 'error', text: expect.stringContaining('refused this request') })
    expect((await history(stored)).at(-1)).toMatchObject({ role: 'assistant', display_kind: 'failed_turn' })
  })

  // Hermes holds a reply that hits a limit and tries again by itself (the service's Retry-After,
  // ten minutes at most, three tries) before giving up, so this takes two waits of about a minute.
  // It and the next only wait, so they do it at once.
  it.concurrent('waits out a limit saying so, then says when it lifts, live and with the saved turn', async () => {
    const { runtime, stored } = await newChat(socket)
    const before = socket.events.length
    const sent = Date.now()
    await socket.request('prompt.submit', { session_id: runtime, text: 'Hello? [[limit: 61]]', profile: 'default' })
    const mine = () => socket.events.slice(before).filter((e) => e.session_id === runtime)
    // The line the app reads the wait from (src/features/chat/errors.ts): no event carries it as data.
    const waiting = await socket.until('Hermes to say it is waiting', () =>
      mine().find((e) => e.type === 'thinking.delta' && limitWait(String((e.payload as { text?: unknown })?.text ?? ''), sent)),
    )
    expect(limitWait(String((waiting.payload as { text?: unknown }).text), sent)).toBe(sent + 61_000)
    const done = await socket.until(
      'Hermes to give up',
      () => mine().find((e): e is GatewayEvent<'message.complete'> => e.type === 'message.complete'),
      240_000,
    )
    expect(done.payload).toMatchObject({ status: 'error', recoverable: true })
    // The app's own reading of when it lifts: a minute after the last try.
    const live = limitLiftsAt(done.payload?.error_surface, sent)
    expect(live).toBeGreaterThan(sent + 61_000)
    expect(live).toBeLessThan(Date.now() + 62_000)
    // Read back later, the saved turn still says when.
    const row = (await history(stored)).at(-1)
    expect(row).toMatchObject({ role: 'assistant', display_kind: 'failed_turn' })
    expect(limitLiftsAt((row?.display_metadata as { error_surface?: unknown } | null)?.error_surface, sent)).toBe(live)
  }, 300_000)

  // "Ask again then" (server/ask-again.ts): Murmur's server keeps the question and asks it again
  // by itself a minute after the limit lifts, with nobody on the chat. Its own store, on the
  // server's own socket, against this Hermes: two waits of a minute before Hermes gives up, then
  // the limit's minute and Murmur's.
  it.concurrent('has a question that stopped at a limit asked again by Murmur once it lifts, with the app gone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'murmur-ask-'))
    const asks = createAskAgain({
      hermes: () => waitingHermes(),
      file: () => join(dir, 'ask-again.json'),
    })
    // What tells the person's devices (server/watch.ts), the way notifications.contract.ts runs it.
    const moments: Moment[] = []
    let watch: ReturnType<typeof createWatcher> | undefined
    const serverSocket = await new Promise<HermesSocket>((open) => {
      const s = openSocket(
        { socketUrl: async () => new URL('/hermes/api/ws', MURMUR.replace(/^http/, 'ws')) },
        { onOpen: () => open(s), onEvent: (event) => watch?.heard(event) },
      )
    })
    watch = createWatcher({ call: serverSocket.call, get: (path) => api.get(path).catch(() => null), tell: (m) => void moments.push(m) })
    const app = await connect()
    try {
      const { runtime, stored } = await newChat(app)
      const text = `What should I cook this week? [[limit: 61 x3 ${stored}]]`
      await app.request('prompt.submit', { session_id: runtime, text, profile: 'default' })
      const done = await app.until(
        'Hermes to give up',
        () => app.events.find((e): e is GatewayEvent<'message.complete'> => e.type === 'message.complete' && e.session_id === runtime),
        240_000,
      )
      expect(done.payload).toMatchObject({ status: 'error', recoverable: true })
      const at = liftsAt(done.payload?.error_surface)
      expect(at).toBeGreaterThan(Date.now())
      const before = await history(stored)
      expect(before.map((r) => r.role)).toEqual(['user', 'assistant'])

      // The tap, then the person closes the app.
      expect(await asks.hold('h', 'default', stored, at!, before[0].id)).toMatchObject({ id: expect.any(String) })
      if (!GATEWAY) {
        expect(asks.list('h')[0].now).toBe(false)
        expect(await asks.tryNow('h', stored, at!)).toBe('stale')
      }
      app.close()

      const after = await (async () => {
        for (const deadline = Date.now() + 330_000; ; await sleep(1000)) {
          await watch.chats()
          const rows = await history(stored)
          if (rows.at(-1)?.role === 'assistant' && rows.at(-1)?.display_kind !== 'failed_turn') return rows
          if (Date.now() > deadline) {
            const reached = (await modelRequests()).filter((r) => JSON.stringify(r.body).includes(stored)).length
            throw new Error(`Never asked again (the model heard it ${reached} times): ${JSON.stringify(rows)}`)
          }
        }
      })()
      // Not before its time: a minute after the limit lifted.
      expect(Date.now()).toBeGreaterThan(at! + MARGIN_MS - 1000)
      // Asked in its own place: the same question once, and its answer. No failed turn left behind.
      expect(after.map((r) => [r.role, r.content])).toEqual([
        ['user', text],
        ['assistant', 'The limit has lifted.'],
      ])
      // The person hears of it like any reply that finishes with the app gone. A chat's note takes the place of the
      // one before it on their devices (they share its tag), so what's left there is the answer. (The watcher may
      // have told of the turn that stopped too, when it saw that one end.)
      const told = () => moments.filter((m): m is Extract<Moment, { kind: 'note' }> => m.kind === 'note' && m.note.tag === `murmur:chat:${stored}`)
      for (const deadline = Date.now() + 30_000; told().at(-1)?.note.body !== 'The limit has lifted.'; await sleep(300)) {
        await watch.chats()
        if (Date.now() > deadline) throw new Error(`Not told: ${JSON.stringify(moments)}`)
      }
      expect(told().at(-1)).toMatchObject({ note: { body: 'The limit has lifted.' } })
      // And then it's forgotten.
      for (const deadline = Date.now() + 30_000; asks.list('h').length; await sleep(500))
        if (Date.now() > deadline) throw new Error('Still kept after it was asked')
    } finally {
      asks.stop()
      app.close()
      serverSocket.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 660_000)
})

describe('a question kept by Murmur', () => {
  it('offers only the actions available on this Hermes through the page routes', async () => {
    const { runtime, stored: chat } = await newChat(socket)
    await turn(socket, runtime, 'Try later [[fail]]')
    const before = await history(chat)
    const at = Date.now() + 3600_000
    const body = JSON.stringify({ profile: 'default', chat, at, row: before[0].id })
    const receipt = async (operation: string) => (await (await fetch('/murmur/ask-again', {
      headers: { 'murmur-operation': operation },
    })).json()).outcome
    const post = async (action: string, bodyForAction?: unknown, operation?: string, minimal = false) => {
      const response = await fetch('/murmur/ask-again' + action, { method: 'POST', headers: {
        'content-type': 'application/json', ...(operation && { 'murmur-operation': operation }),
        ...(minimal && { prefer: 'return=minimal' }),
      }, body: JSON.stringify(bodyForAction) ?? body })
      expect(response.status).toBe(200)
      return response.json()
    }
    const operation = crypto.randomUUID()
    const first = await post('', undefined, operation)
    expect(await receipt(operation)).toEqual(first)
    expect(await receipt(crypto.randomUUID())).toBeUndefined()
    expect(first).toEqual({ ok: true, id: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/), ...(!GATEWAY && { now: false }) })
    const waiting = (id: string) => ({
      state: 'waiting', rev: expect.any(Number), until: Math.floor(at / 1000),
      detail: { v: 1, wait: { id, ...(!GATEWAY && { now: false }) } },
    })
    const target = { tag: 'murmur:chat:' + chat, hermes: 'env' }
    const read = await fetch('/murmur/notifications/live', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(target),
    })
    expect(await read.json()).toEqual({ ...target, live: waiting(first.id) })
    const gone = { state: 'gone', rev: expect.any(Number) }
    if (!GATEWAY) expect(await post('/now')).toEqual({ result: 'stale', live: waiting(first.id) })
    const cancel = crypto.randomUUID()
    expect(await post('/cancel', undefined, cancel)).toEqual({ ok: true, result: 'cancelled', live: gone })
    expect(await receipt(cancel)).toEqual({ ok: true, result: 'cancelled' })
    // A page can skip the live read. Phones still get it by default.
    expect(await post('/now', { chat, id: first.id }, crypto.randomUUID(), true)).toEqual({ result: 'stale' })
    const second = await post('')
    expect(await post('/cancel', { chat, id: second.id }, crypto.randomUUID(), true)).toEqual({ ok: true, result: 'cancelled' })
    const { id } = await post('')
    expect(id).not.toBe(first.id)
    const { held } = await (await fetch('/murmur/ask-again')).json()
    expect(held).toContainEqual(expect.objectContaining({ chat, at, id }))
    for (const old of [first.id, null, '', at]) {
      expect(await post('/now', { chat, id: old, at })).toEqual({ result: 'stale', live: waiting(id) })
      expect(await post('/cancel', { chat, id: old, at })).toEqual({ ok: false, result: 'stale', live: waiting(id) })
    }
    expect(await history(chat)).toEqual(before)
    const early = crypto.randomUUID()
    const tried = await post('/now', { chat, id }, early)
    expect(await receipt(early)).toEqual({ result: tried.result })
    expect(tried.result).toBe(GATEWAY ? 'accepted' : 'stale')
    if (GATEWAY) expect(['working', 'gone']).toContain(tried.live.state)
    else expect(tried.live).toEqual(waiting(id))
    if (!GATEWAY) expect(await post('/cancel', { chat, id })).toEqual({ ok: true, result: 'cancelled', live: gone })
  })

  it('recognises a wait saved with only the row before the update', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'murmur-ask-'))
    const file = () => join(dir, 'ask-again.json')
    const asks = createAskAgain({ file, hermes: () => waitingHermes() })
    try {
      const { runtime, stored } = await newChat(socket)
      await turn(socket, runtime, 'Before the update [[fail]]')
      const row = (await history(stored))[0].id
      const at = Date.now() + 60_000
      writeFileSync(file(), JSON.stringify({ held: [{ connection: 'h', profile: 'default', chat: stored, row, at, tries: 0 }] }))
      await asks.resume()
      expect(asks.list('h')[0]).toMatchObject({ chat: stored, row, at })
      expect(JSON.parse(readFileSync(file(), 'utf8')).held[0].digest).toMatch(/^[a-f0-9]{64}$/)
      expect(asks.cancel('h', stored, at)).toBe(true)
    } finally {
      asks.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.each([false, true])('checks the history before returning a cut question to one page (sent: %s)', async (sent) => {
    const dir = mkdtempSync(join(tmpdir(), 'murmur-ask-'))
    const file = () => join(dir, 'ask-again.json')
    const hermes = waitingHermes()
    const open = hermes.open
    hermes.open = (handlers) => {
      const link = open(handlers)
      const call = link.call
      link.call = async <T>(method: string, params?: Record<string, unknown>) => {
        if (method !== 'prompt.submit') return call<T>(method, params)
        // The gateway really rewound. The dashboard normally cuts and
        // submits together: force the same gap with its own Undo.
        if (sent) await call(method, params)
        else if (!GATEWAY) await call('session.undo', { session_id: params?.session_id })
        link.close()
        throw new Error('Lost connection')
      }
      return link
    }
    let now = Date.now()
    const asks = createAskAgain({ file, hermes: () => hermes, now: () => now })
    let restarted: Awaited<ReturnType<typeof startMurmur>> | undefined
    try {
      const { runtime, stored } = await newChat(socket)
      await turn(socket, runtime, 'Earlier [[say: Kept]]')
      const text = 'These exact words [[fail]]'
      await turn(socket, runtime, text)
      const at = now + 60_000
      expect(await asks.hold('env', 'default', stored, at)).toMatchObject({ id: expect.any(String) })
      now = at + MARGIN_MS
      await asks.due('env\n' + stored)
      asks.stop()
      expect(JSON.parse(readFileSync(file(), 'utf8')).recovery).toMatchObject([{ text }])
      await vi.waitFor(async () => {
        const rows = await history(stored)
        expect(rows.map((r) => r.role)).toEqual(sent ? ['user', 'assistant', 'user', 'assistant'] : ['user', 'assistant'])
      }, { timeout: 20_000 })

      // Restart on that file. The page uses the actual signed-in routes.
      restarted = await startMurmur(HERMES.url, dir)
      const fetchPage = fetch
      vi.stubGlobal('fetch', (path: string, init: RequestInit) => fetchPage(restarted!.url + path, init))
      expect(await recoveredQuestion('default', stored + '-other')).toBeUndefined()
      const question = await recoveredQuestion('default', stored)
      if (sent) expect(question).toBeUndefined()
      else {
        expect(question?.text).toBe(text)
        const take = (receipt: string) => tookQuestion('default', stored, question!.key, receipt, question!.row, question!.text)
        expect((await Promise.all([take('one'), take('two')])).sort()).toEqual([false, true])
        expect(await recoveredQuestion('default', stored)).toBeUndefined()
      }
      expect(JSON.parse(readFileSync(file(), 'utf8')).recovery).toEqual([])
    } finally {
      vi.unstubAllGlobals()
      asks.stop()
      await restarted?.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('tells a short turn entirely between polls', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'murmur-short-'))
    let now = Date.now() - 600_000
    const asks = createAskAgain({ hermes: () => waitingHermes(), file: () => join(dir, 'wait.json'), now: () => now })
    const app = await connect()
    const moments: Moment[] = []
    const watch = createWatcher({
      call: (method, params) => socket.request(method, params),
      get: (path) => api.get(path).catch(() => null),
      tell: (moment) => moments.push(moment),
    })
    try {
      const { stored, runtime } = await newChat(app)
      await turn(app, runtime, `First [[limit: 3 x3 ${stored}]]`)
      const at = now + 60_000
      expect(await asks.hold('h', 'default', stored, at)).toMatchObject({ id: expect.any(String) })
      await watch.chats()
      app.close()
      // Advance only the timer. Miss the entire retry and hear only a change without names.
      now = at + MARGIN_MS
      await asks.due('h\n' + stored)
      expect((await history(stored)).at(-1)?.content).toBe('The limit has lifted.')
      watch.heard({ type: 'sessions.changed', payload: {} })
      const told = () => moments.filter((m) => m.kind === 'note' && m.note.tag === `murmur:chat:${stored}`)
      for (const deadline = Date.now() + 30_000; !told().length && Date.now() < deadline; await sleep(300)) await watch.chats()
      expect(told().at(-1)).toMatchObject({ note: { body: 'The limit has lifted.' } })
    } finally {
      asks.stop()
      app.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 120_000)

  it.each([false, true])('leaves a changed tail alone (second wait: %s)', async (second) => {
    const dir = mkdtempSync(join(tmpdir(), 'murmur-ask-'))
    // Move only Murmur's clock. Hermes really saves both stopped turns.
    let now = Date.now() - 600_000
    const told: string[] = []
    const asks = createAskAgain({
      hermes: () => waitingHermes(),
      file: () => join(dir, 'ask-again.json'),
      now: () => now,
      tell: (_h, _c, state) => void told.push(state),
    })
    const app = await connect()
    try {
      const { runtime, stored } = await newChat(app)
      const text = second ? 'First [[limit: 3]]' : 'First [[fail]]'
      await turn(app, runtime, text)
      const at = now + 60_000
      expect(await asks.hold('h', 'default', stored, at)).toMatchObject({ id: expect.any(String) })
      if (second) {
        now = at + MARGIN_MS
        await asks.due('h\n' + stored)
        expect(told).toEqual(['waiting', 'working', 'waiting'])
        expect(asks.list('h')[0].row).toBe((await history(stored))[0].id)
      }
      const next = asks.list('h')[0]
      await turn(app, runtime, 'Different [[fail]]')
      const before = await history(stored)
      expect(before.at(-2)?.content).toBe('Different [[fail]]')
      now = next.at + MARGIN_MS
      await asks.due('h\n' + stored)
      expect(asks.list('h')).toEqual([])
      expect(told.at(-1)).toBe('gone')
      expect(await history(stored)).toEqual(before)
    } finally {
      app.close()
      asks.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('around a turn', () => {
  it('takes a picture and a file, and serves them back', async () => {
    const { runtime, stored } = await newChat(socket)
    const dot = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const image = await socket.request('image.attach_bytes', { session_id: runtime, content_base64: dot, filename: 'dot.png' })
    expect(image.path).toMatch(/\.png$/)
    const file = await socket.request('file.attach', { session_id: runtime, name: 'notes.txt', data_url: 'data:text/plain;base64,aGVsbG8gbXVybXVy' })
    expect(file.ref_text).toMatch(/^@file:/)
    expect(file.path).toEqual(expect.any(String))

    await turn(socket, runtime, `${file.ref_text} Have a look [[say: Seen]]`)

    const read = await api.get(`/api/fs/read-text?${new URLSearchParams({ path: file.path })}`)
    expect(read).toMatchObject({ text: 'hello murmur', truncated: false, binary: false, byteSize: 12 })
    // As src/features/media/files.ts links it, once the chat is saved: by its stored id (a runtime id is a 404).
    const download = await fetch(`/hermes/api/fs/download?${new URLSearchParams({ path: image.path, session_id: stored, profile: 'default' })}`)
    expect(download.status).toBe(200)
    expect(download.headers.get('content-type')).toBe('image/png')
  })

  it('answers a side question without touching the chat', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'Main thread [[say: Main answer]]')
    const { task_id } = await socket.request('prompt.btw', { session_id: runtime, text: 'Quick one [[say: Side answer]]' })
    const done = await socket.until('the side answer', () => socket.of(runtime).find((e) => e.type === 'btw.complete' && (e.payload as { task_id: string }).task_id === task_id))
    expect(done.payload).toMatchObject({ task_id, text: 'Side answer' })
    expect((await history(stored)).map((r) => r.content)).toEqual(['Main thread [[say: Main answer]]', 'Main answer'])
  })

  it('switches one chat’s model and thinking, leaving the agent’s alone', async () => {
    const { runtime } = await newChat(socket)
    // A dashboard that keeps the chats drops a pick that lands while the chat's agent is still being built, so
    // pick once it's up. (A gateway Hermes builds it for a turn, and takes a pick before.)
    if (!GATEWAY) await socket.event('session.info', runtime)
    const { provider } = await api.get('/api/model/options')
    // What chats.ts sends when a chat's model is picked.
    const set = await socket.request('config.set', { session_id: runtime, key: 'model', value: `murmur-fake-large --provider ${provider} --session` })
    expect(set).toMatchObject({ value: 'murmur-fake-large', confirm_required: false })
    await socket.request('config.set', { session_id: runtime, key: 'reasoning', value: 'high' })
    const ask = `Which model? ${runtime} [[say: Large]]`
    await turn(socket, runtime, ask)
    // This chat's own request: Hermes may ask the model about other chats in the background meanwhile.
    const mine = (await modelRequests()).filter(
      (r) => r.body.tools?.length && JSON.stringify(r.body.messages ?? []).includes(ask),
    )
    expect(mine.at(-1)?.body).toMatchObject({ model: 'murmur-fake-large', reasoning_effort: 'high' })
    expect((await api.get('/api/model/info')).model).toBe('murmur-fake-small')
  })

  // What a chat was on, for when Hermes has let it go and it's opened again, asked for as chats.ts resume
  // does. A gateway Hermes keeps it with the chat, and says so, so one picked on another device stays. A
  // dashboard that keeps the chats opens it on the agent's own again: this browser puts it back (restorePick).
  it(`${GATEWAY ? 'keeps a chat’s own' : 'forgets a chat’s'} model and thinking for when it’s opened again, and says so`, async () => {
    const { runtime, stored } = await newChat(socket)
    if (!GATEWAY) await socket.event('session.info', runtime)
    const { provider } = await api.get('/api/model/options')
    await socket.request('config.set', { session_id: runtime, key: 'model', value: `murmur-fake-large --provider ${provider} --session` })
    await socket.request('config.set', { session_id: runtime, key: 'reasoning', value: 'high' })
    await turn(socket, runtime, 'Hi [[say: Hello]]')
    await socket.request('session.close', { session_id: runtime, profile: 'default' })
    const other = await connect()
    try {
      const res = await other.request<{ session_id: string; info?: { model?: string; reasoning_effort?: string } }>('session.resume', {
        session_id: stored,
        profile: 'default',
        source: 'desktop',
        omit_messages: true,
        lazy: true,
      })
      if (GATEWAY) expect(res.info).toMatchObject({ model: 'murmur-fake-large', reasoning_effort: 'high' })
      else expect(res.info).toMatchObject({ model: 'murmur-fake-small' })
      const ask = `And now? ${runtime} [[say: Still here]]`
      await turn(other, res.session_id, ask)
      const mine = (await modelRequests()).filter((r) => r.body.tools?.length && JSON.stringify(r.body.messages ?? []).includes(ask))
      expect(mine.at(-1)?.body).toMatchObject(
        GATEWAY ? { model: 'murmur-fake-large', reasoning_effort: 'high' } : { model: 'murmur-fake-small', reasoning_effort: 'medium' },
      )
    } finally {
      other.close()
    }
  })

  it('has no goal set on a new chat', async () => {
    const { runtime } = await newChat(socket)
    const { control } = await socket.request('session.control.read', { session_id: runtime, profile: 'default' })
    expect(control).toHaveProperty('goal', null)
  })
})

describe('a running turn', () => {
  it('says it is busy, and stops when interrupted', async () => {
    const { runtime, stored } = await newChat(socket)
    await socket.request('prompt.submit', { session_id: runtime, text: `Count [[slow: 300]] [[say: ${'one two three four five six seven eight nine ten '.repeat(3)}]]` })
    await socket.event('message.delta', runtime)

    const { sessions } = await socket.request<{ sessions: { session_key: string; status: string }[] }>('session.active_list', {})
    expect(sessions.find((s) => s.session_key === stored)?.status).toMatch(/^(working|starting)$/)

    await socket.request('session.interrupt', { session_id: runtime })
    const done = await socket.event('message.complete', runtime)
    expect(done.payload?.status).toBe('interrupted')
  })

  it('stamps the chat newer with every step, not just the reply, and lists it as working until then', async () => {
    // Why a chat mid-turn keeps its place in Murmur's lists (src/state/status.ts).
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'First [[say: One]]')
    const lastActive = async () =>
      (await api.get(`/api/sessions?${q('default')}&limit=60&order=recent`)).sessions.find((s: { id: string }) => s.id === stored)
        ?.last_active as number
    const status = async () =>
      (await socket.request<{ sessions: { session_key: string; status: string }[] }>('session.active_list', {})).sessions.find(
        (s) => s.session_key === stored,
      )?.status
    const before = await lastActive()
    await sleep(1100)

    const from = socket.events.length
    const sleeps = [1, 2].map(() => ({ name: 'terminal', args: { command: 'sleep 2' } }))
    await socket.request('prompt.submit', { session_id: runtime, text: `Two steps ${toolsTag(sleeps)}` })
    await socket.until('the first step', () => socket.events.slice(from).find((e) => e.type === 'tool.complete' && e.session_id === runtime))
    await sleep(300)
    const mid = await lastActive()
    expect(mid).toBeGreaterThan(before)
    expect(await status()).toBe('working')

    await socket.until('the reply', () => socket.events.slice(from).find((e) => e.type === 'message.complete' && e.session_id === runtime))
    expect(await lastActive()).toBeGreaterThan(mid)
    // It comes to rest as the turn wraps up.
    for (let i = 0; i < 40 && (await status()) === 'working'; i++) await sleep(250)
    expect(await status()).not.toBe('working')
  })

  it('takes a message sent the moment it is stopped as a turn of its own, answered', async () => {
    // Stop, then send at once (src/state/chats.ts stop and send): the message waits for the stop, it isn't refused.
    const { runtime, stored } = await newChat(socket)
    const from = socket.events.length
    await socket.request('prompt.submit', { session_id: runtime, text: `Count [[slow: 200]] [[say: ${'one two three four five six seven eight nine ten '.repeat(3)}]]`, profile: 'default' })
    await socket.until('the reply under way', () => socket.events.slice(from).find((e) => e.type === 'message.delta' && e.session_id === runtime))
    await socket.request('session.interrupt', { session_id: runtime })
    await socket.request('prompt.submit', { session_id: runtime, text: 'Next [[say: Two]]', profile: 'default' })
    const done = await socket.until('the next reply', () =>
      socket.events
        .slice(from)
        .find((e) => e.type === 'message.complete' && e.session_id === runtime && (e.payload as { text?: string }).text === 'Two'),
    )
    expect(done).toBeDefined()
    const rows = await history(stored)
    expect(rows.filter((r) => r.role === 'user').map((r) => r.content)).toContain('Next [[say: Two]]')
    expect(rows.at(-1)).toMatchObject({ role: 'assistant', content: 'Two' })
  })

  it('takes a nudge mid-turn with session.steer', async () => {
    const { runtime } = await newChat(socket)
    await socket.request('prompt.submit', { session_id: runtime, text: 'Go [[slow: 200]] [[say: a b c d e f g h]]' })
    await socket.event('message.delta', runtime)
    await expect(socket.request('session.steer', { session_id: runtime, text: 'Shorter please' })).resolves.toBeDefined()
    await socket.event('message.complete', runtime)
  })

  it('saves where a reply changed course, including the words before the change', async () => {
    const { runtime, stored } = await newChat(socket)
    const text = 'Stay home [[say: Dinner]]'
    const from = socket.events.length
    await socket.request('prompt.submit', { session_id: runtime, text: 'Go [[slow: 250]] [[say: a b c d e f g h i j k l]]', profile: 'default' })
    await socket.event('message.delta', runtime)
    await expect(socket.request('session.redirect', { session_id: runtime, text })).resolves.toMatchObject({ status: 'redirected' })
    await socket.until('the new answer', () => socket.events.slice(from).find((e) =>
      e.type === 'message.complete' && e.session_id === runtime && (e.payload as { text?: string }).text === 'Dinner',
    ))
    const rows = await history(stored)
    expect(rows.filter((r) => r.role === 'user' && r.content === text)).toHaveLength(1)
    expect(rows.at(-2)).toMatchObject({ role: 'user', content: text, api_content: expect.stringContaining('[Context from the interrupted assistant response]') })
    expect(rows.at(-3)).toMatchObject({ role: 'assistant', content: expect.stringMatching(/^a/) })
    expect(rows.at(-1)).toMatchObject({ role: 'assistant', content: 'Dinner' })
  })

  // A nudge with no step left in the reply to take it is answered after that reply, as a reply of its
  // own, and the reply it came during keeps its words. (A gateway Hermes answers it in the same turn, from a
  // first step again, its words going on in the reply's: shared/chat-wire.ts tells the two apart.)
  it('answers a nudge after the reply it came during, as a reply of its own', async () => {
    const { runtime, stored } = await newChat(socket)
    const from = socket.events.length
    const mine = () => socket.events.slice(from).filter((e) => e.session_id === runtime)
    const ends = () => mine().filter((e) => e.type === 'message.complete')
    await socket.request('prompt.submit', { session_id: runtime, text: 'Go [[slow: 200]] [[say: a b c d e f g h]]' })
    await socket.event('message.delta', runtime)
    await expect(socket.request('session.steer', { session_id: runtime, text: 'Shorter [[say: Short]]' })).resolves.toMatchObject({ status: 'queued' })
    await socket.until('the nudge answered', () => (ends().length >= 2 ? true : undefined), 120_000)
    const turns: string[][] = []
    for (const e of mine()) {
      if (e.type === 'message.start') turns.push([])
      else if (e.type === 'message.delta') turns.at(-1)?.push(String((e.payload as { text?: unknown }).text ?? ''))
    }
    expect(mine().flatMap((e) => (e.type === 'message.start' || e.type === 'message.complete' ? [e.type] : []))).toEqual([
      'message.start',
      'message.complete',
      'message.start',
      'message.complete',
    ])
    expect(turns.map((words) => words.join('').trim())).toEqual(['a b c d e f g h', 'Short'])
    await sleep(500)
    expect((await history(stored)).filter((r) => r.role === 'user' || r.role === 'assistant').map((r) => [r.role, r.content])).toEqual([
      ['user', 'Go [[slow: 200]] [[say: a b c d e f g h]]'],
      ['assistant', 'a b c d e f g h'],
      ['user', 'Shorter [[say: Short]]'],
      ['assistant', 'Short'],
    ])
  })

  // Too late to steer: the reply's over at Hermes, its end maybe not yet heard in Murmur. Hermes turns
  // the nudge away rather than keep it for a step that won't come, and Murmur asks it once the reply
  // has ended there (src/state/chats.ts deliver).
  it('turns away a nudge that comes once the reply is over, saving nothing of it', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'Go [[say: Done]]')
    // (Hermes lets the chat go a moment after the reply's end: until then a nudge is still taken.)
    const running = async () =>
      (await socket.request<{ sessions?: { id?: string; running?: boolean }[] }>('session.list', { profile: 'default', limit: 10, include_hidden: true })).sessions?.find(
        (r) => r.id === stored,
      )?.running === true
    for (let i = 0; i < 40 && (await running()); i++) await sleep(250)
    await expect(socket.request('session.steer', { session_id: runtime, text: 'Shorter please' })).resolves.toMatchObject({ status: 'rejected' })
    await sleep(1500)
    expect((await history(stored)).map((r) => r.content)).not.toContain('Shorter please')
  })

  // A nudge as the reply wraps up, after its last word: Hermes's own image can take it in there and keep it
  // until the next message, answered only then (1.0.3 still did). Umbrel's image turns it away instead
  // (patch-umbrel-late-steer.py in hermes-agent-umbrel). One taken in must be answered before the next question.
  it.skipIf(!UMBREL_IMAGE)('answers a nudge as a reply wraps up, or turns it away, never keeping it for later', async () => {
    const { runtime, stored } = await newChat(socket)
    const running = async () =>
      (await socket.request<{ sessions?: { id?: string; running?: boolean }[] }>('session.list', { profile: 'default', limit: 10, include_hidden: true })).sessions?.find(
        (r) => r.id === stored,
      )?.running === true
    const quiet = async () => {
      for (let i = 0; i < 60 && (await running()); i++) await sleep(250)
    }
    const kept: number[] = []
    const expected: string[] = []
    const unknown: number[] = []
    const turnedAway: string[] = []
    // Start with a nudge while words are still coming, even if this machine
    // never gets one in between the last word and the end of the reply.
    await socket.request('prompt.submit', { session_id: runtime, text: 'Go [[slow: 200]] [[say: a b c d e f g h]]' })
    await socket.event('message.delta', runtime)
    await expect(socket.request('session.steer', { session_id: runtime, text: 'First [[say: Early]]' })).resolves.toMatchObject({ status: 'queued' })
    await socket.until('the first nudge answered', () => socket.of(runtime).find((e) =>
      e.type === 'message.complete' && (e.payload as { text?: string }).text === 'Early',
    ))
    expected.push('a b c d e f g h', 'Early')
    await quiet()
    // A reply, then a nudge a little later each time: from its last word until well after Hermes lets the chat go.
    for (let wait = 0; wait <= 400; wait += 40) {
      const from = socket.events.length
      const words = `w${wait} x y z`
      expected.push(words)
      await socket.request('prompt.submit', { session_id: runtime, text: `Go [[slow: 30]] [[say: ${words}]]` })
      await socket.until('the whole reply', () =>
        socket.events
          .slice(from)
          .filter((e) => e.session_id === runtime && e.type === 'message.delta')
          .map((e) => String((e.payload as { text?: unknown }).text ?? ''))
          .join('')
          .trim() === words
          ? true
          : undefined,
      )
      await sleep(wait)
      const text = `Nudge [[say: Got ${wait}]]`
      const res = await socket.request<{ status?: string; delivered?: boolean }>('session.steer', { session_id: runtime, text })
      await quiet()
      if (res.status === 'unknown') {
        unknown.push(wait)
        continue
      }
      expected.push(`Got ${wait}`)
      if (res.status === 'rejected') {
        if (GATEWAY) expect(res.delivered).toBe(false)
        // Murmur can now ask it once as the next question.
        turnedAway.push(text)
        await turn(socket, runtime, text)
        await quiet()
        continue
      }
      expect(res.status).toBe('queued')
      // Taken in: answered with nothing else sent (in this reply, or as a turn of its own just after it).
      const answered = async () =>
        (await history(stored)).some((r) => r.role === 'assistant' && r.content === `Got ${wait}`)
      let found = await answered()
      for (let i = 0; i < 20 && !found; i++) found = (await sleep(250), await answered())
      if (!found) kept.push(wait)
      await quiet()
    }
    // A last question flushes anything still held. Check the saved order too:
    // each accepted nudge answered once, before the next answer, none after it.
    await turn(socket, runtime, 'One more [[say: Last]]')
    await quiet()
    const rows = await history(stored)
    const answers = rows.filter((r) => r.role === 'assistant' && r.content).map((r) => r.content)
    expect(unknown).toEqual([])
    expect(answers).toEqual([...expected, 'Last'])
    expect(kept).toEqual([])
    // (The nudges did go on past the reply's end at Hermes, where they were turned away.)
    expect(turnedAway.length).toBeGreaterThan(0)
    expect(rows.filter((r) => r.role === 'user' && turnedAway.includes(r.content ?? '')).map((r) => r.content)).toEqual(turnedAway)
  })

  // Ask next (/queue): Murmur holds the message while a reply is under way, and sends it the moment
  // the reply ends (src/state/chats.ts afterReply), rather than leave it to Hermes's own queue (sendNext).
  it('takes a message sent the moment its reply ends as a turn of its own, saved after that reply', async () => {
    const { runtime, stored } = await newChat(socket)
    const from = socket.events.length
    const ends = () =>
      socket.events
        .slice(from)
        .filter((e): e is GatewayEvent<'message.complete'> => e.type === 'message.complete' && e.session_id === runtime)
    await socket.request('prompt.submit', { session_id: runtime, text: 'First [[slow: 100]] [[say: one two three four]]' })
    await socket.until('the reply', () => ends()[0])
    // Straight away, queued in case Hermes is still wrapping the reply up.
    const next = await socket.request<{ status?: string; user_row_id?: number; submission_id?: string }>('prompt.submit', {
      session_id: runtime,
      text: 'Then this [[say: Second]]',
      queued: true,
    })
    await socket.until('its reply', () => ends()[1], 60_000)
    expect(ends()[1].payload).toMatchObject({ status: 'complete', text: 'Second' })
    const rows = await history(stored)
    expect(rows.filter((r) => r.role === 'user' || (r.role === 'assistant' && r.content)).map((r) => `${r.role}: ${r.content}`)).toEqual([
      'user: First [[slow: 100]] [[say: one two three four]]',
      'assistant: one two three four',
      'user: Then this [[say: Second]]',
      'assistant: Second',
    ])
    // Murmur learns which saved message it is, from the answer or from its turn's end.
    const row = rows.find((r) => r.content === 'Then this [[say: Second]]')?.id
    expect(next.user_row_id ?? ends()[1].payload?.persisted_turn?.user_row_id).toBe(row)
    // Where the answer can't say (a gateway Hermes), the turn's end names it by the name it went under.
    const end = ends()[1].payload?.persisted_turn as { submission_id?: string } | undefined
    if (next.user_row_id == null) expect(end?.submission_id).toBe(next.submission_id)
  })
})

// A widget's answer goes as a hidden message (chats.ts sendHidden): never shown, so Murmur keeps its row to
// know the turn's end isn't naming a message it's missing.
describe('a hidden message', () => {
  it('is named when Hermes takes it, and its turn’s end names it too', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'Hello [[say: Hi]]')
    const from = socket.events.length
    const res = await socket.request<{ status?: string; user_row_id?: number }>('prompt.submit', {
      session_id: runtime,
      text: 'Picked Tuesday [[say: Tuesday it is]]',
      profile: 'default',
      display_kind: 'hidden',
    })
    const end = await socket.until('its reply', () =>
      socket.events.slice(from).find((e): e is GatewayEvent<'message.complete'> => e.type === 'message.complete' && e.session_id === runtime),
    )
    const hidden = (await history(stored)).find((r) => r.display_kind === 'hidden')
    expect(hidden).toBeDefined()
    expect(end.payload).toMatchObject({ status: 'complete', persisted_turn: { user_row_id: hidden!.id } })
    // (A gateway Hermes may not say when it takes it: then the turn's end reads the chat again.)
    if (res.user_row_id != null) expect(res.user_row_id).toBe(hidden!.id)
  })
})

describe('a helper sent off', () => {
  // The chat's own agent is named with every call about it (another agent's chats live with that agent on
  // a gateway Hermes): calling a helper back is one of them, else Hermes looks for it with the main agent.
  it('is called back from a chat of another agent, and stops', async () => {
    const agent = agentName('helpers')
    await socket.request('profiles.create', { name: agent, share_auth: true }, 120_000)
    try {
      const { runtime } = await newChat(socket, agent)
      const goal = 'Take your time [[slow: 400]] [[say: one two three four five six seven eight nine ten eleven twelve]]'
      await turn(socket, runtime, `Ask a helper [[tool: delegate_task {"goal":"${goal}"}]]`, agent)
      const started = await socket.until('the helper at work', () =>
        socket.of(runtime).find((e) => e.type === 'subagent.start' || e.type === 'subagent.progress' || e.type === 'subagent.thinking'),
      )
      const helper = String((started.payload as { subagent_id?: unknown }).subagent_id)
      await expect(socket.request('subagent.interrupt', { session_id: runtime, subagent_id: helper })).resolves.toMatchObject({ found: true })
      const back = await socket.until('the helper to stop', () => socket.of(runtime).find((e) => e.type === 'subagent.complete'), 60_000)
      expect((back.payload as { status?: string }).status).not.toBe('completed')
      // No longer at work, it isn't found, and that's no error: Murmur asks again how it is (chats.ts stopHelper).
      await expect(socket.request('subagent.interrupt', { session_id: runtime, subagent_id: helper })).resolves.toMatchObject({ found: false })
    } finally {
      await removeAgent(agent)
    }
  })

  it('works in the background, and Hermes wakes the agent with a marked message when it’s back', async () => {
    const { runtime, stored } = await newChat(socket)
    // The goal comes back in the wake, so the woken reply streams slowly too.
    const goal = 'Look it up [[slow: 100]] [[say: one two three four five six seven eight nine ten]]'
    const done = await turn(socket, runtime, `Ask a helper [[tool: delegate_task {"goal":"${goal}"}]]`)
    expect(done.payload).toMatchObject({ text: '[[tool done]]', status: 'complete' })

    // The call comes back at once, saying what it sent off.
    const call = socket.of(runtime).find((e) => e.type === 'tool.complete' && (e.payload as { name?: string }).name === 'delegate_task')!
    const result = (call.payload as { result?: unknown }).result
    const sent = (typeof result === 'string' ? JSON.parse(result) : result) as Record<string, unknown>
    expect(sent).toMatchObject({ status: 'dispatched', delegation_id: expect.any(String), goals: [goal] })

    // It keeps working after the turn, under the id the call gave it.
    const back = await socket.until('the helper to finish', () =>
      socket.of(runtime).find((e) => e.type === 'subagent.complete'),
    )
    expect(back.payload).toMatchObject({ delegation_id: sent.delegation_id, status: 'completed' })
    if (Array.isArray(sent.subagent_ids)) expect(sent.subagent_ids).toContain((back.payload as { subagent_id?: string }).subagent_id)

    // Then Hermes starts a turn of its own. Its message is saved a moment after
    // the turn starts (chats.ts looks again for it), well before the turn ends.
    await socket.until('the agent to be woken', () => socket.of(runtime).filter((e) => e.type === 'message.start').at(1))
    let saved: Row | undefined
    for (let i = 0; i < 100 && !saved; i++) {
      saved = (await history(stored)).find((r) => r.display_kind === 'async_delegation_complete')
      if (!saved) await sleep(20)
    }
    expect(saved).toBeDefined()
    expect(socket.of(runtime).filter((e) => e.type === 'message.complete')).toHaveLength(1)
    const answered = await socket.until('the woken turn to finish', () =>
      socket.of(runtime).filter((e) => e.type === 'message.complete').at(1),
    )
    const rows = (await history(stored)) as (Row & SavedRow)[]
    const wake = rows.find((r) => r.display_kind === 'async_delegation_complete')!
    // (A gateway keeps none of that as data, only in the report's words, which wakeItems reads.)
    expect(wake).toMatchObject({
      role: 'user',
      ...(!GATEWAY && {
        display_metadata: { delegation_id: sent.delegation_id, task_count: 1, completed_count: 1, failed_count: 0, duration_seconds: expect.any(Number) },
      }),
    })
    expect(answered.payload).toMatchObject({ persisted_turn: { user_row_id: wake.id } })

    // What Murmur makes of it: not your message, but the helper back, as the call named it.
    expect(rows.filter((r) => r.role === 'user' && isYours(r)).map((r) => r.content)).toEqual([expect.stringMatching(/^Ask a helper/)])
    const errands = errandsOf(rows)
    const [item] = wakeItems(wake, 'w', errands)
    expect(item).toMatchObject({ kind: 'wake', reason: 'helpers', delegationId: sent.delegation_id, helpers: 1, failed: 0, rowId: wake.id })
    // Its card stays in the turn that sent it, done now: what it said and how long it took, by the report under the wake.
    const dispatch = rows.find((r) => r.role === 'tool' && r.tool_name === 'delegate_task')!
    const { subagent_id, summary } = back.payload as { subagent_id?: string; summary?: string }
    const [card] = sentItems(dispatch, errands)
    expect(card).toMatchObject({ kind: 'helper', goal, status: 'done', subagentId: subagent_id, summary: summary?.trim() })
    expect(card.endedAt! - card.startedAt).toBeGreaterThan(0)
  })

  /**
   * A helper sent off with a reply too long to keep word for word, and back, with a heart on what the agent
   * said to that. The answer to your next message says the chat is full, and Hermes summarizes it once that's
   * done, or before its next step (`midReply`): up to the long reply, since it keeps your last message and what
   * came just before it, the wake first.
   */
  async function backThenSummarized(first: string, { midReply = false } = {}) {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, first)
    const goal = 'Look it up [[say: Found it]]'
    const asked = await turn(socket, runtime, `Ask a helper ${toolsTag([{ name: 'delegate_task', args: { goal } }])} [[say: ${LONG}]]`)
    expect(asked.payload).toMatchObject({ status: 'complete' })
    await socket.until('the helper to be back and answered', () =>
      socket.of(runtime).filter((e) => e.type === 'message.complete').at(2),
    )
    await socket.request('message.react', { session_id: runtime, newest_role: 'assistant', emoji: '❤️' })
    // (Hermes writes a summary while the step runs, and puts it off if the step is done first: this one takes its time.)
    await turn(socket, runtime, midReply ? 'And now? [[tool: terminal {"command":"sleep 2"}]] [[tokens: 230000 once]]' : 'And now? [[say: Done]] [[tokens: 230000]]')
    await turn(socket, runtime, 'Thanks [[say: Sure]]')

    const path = `/api/sessions/${stored}/messages?${q('default')}&order=latest&limit=500&include_compacted=true`
    const rows = (await api.get<{ messages: (Row & SavedRow)[] }>(path)).messages
    expect(rows.some((r) => holdsSummary(r))).toBe(true)
    const wake = rows.find((r) => r.role === 'user' && /^\[ASYNC DELEGATION/.test(r.display_content ?? r.content ?? ''))!
    expect(wake).toBeDefined()
    return { rows, wake }
  }

  /** What Murmur makes of it: the helper back, and the wake never a message of yours. */
  function readsBack(rows: (Row & SavedRow)[], wake: Row & SavedRow) {
    expect(isYours(wake)).toBe(false)
    expect(wakeReason(wake, true)).toBe('helpers')
    const yours = rows.filter((r) => r.role === 'user' && isYours(r)).map((r) => (r.display_content ?? r.content ?? '').split(' ')[0])
    expect(yours).toEqual(['Hello', 'Ask', 'And', 'Thanks'])
    const dispatch = rows.find((r) => r.role === 'tool' && r.tool_name === 'delegate_task')!
    expect(sentItems(dispatch, errandsOf(rows)).map((h) => h.status)).toEqual(['done'])
  }

  it('is back once Hermes has summarized the chat it came back in, in the middle of a reply', async () => {
    // A chat that opens on a step of the agent's: its summary is a message of its own. In the middle of a
    // reply, Hermes saves the messages it keeps again with no mark or notes: the wake's say what it is, and an
    // answer's hold the heart on it. (After a reply, it keeps both, as the Umbrel image always does.)
    const { rows, wake } = await backThenSummarized('Hello [[tool: terminal {"command":"echo hi"}]]', { midReply: true })
    expect(holdsSummary(wake)).toBe(false)
    const hearts = rows.filter((r) => r.display_metadata?.reactions?.length).length
    if (UMBREL_IMAGE) expect([wake.display_kind, hearts]).toEqual(['async_delegation_complete', 1])
    else if (GATEWAY) {
      expect(wake.display_kind, fixed('folded-wakes')).toBeFalsy()
      expect(hearts, fixed('folded-wakes')).toBe(0)
    }
    readsBack(rows, wake)
  })

  it('is back once Hermes has folded its summary of the chat into the message that woke the agent', async () => {
    // With nothing kept as it was at the head of the chat, the summary opens it as a message of yours, and
    // when the wake is the first message it keeps, Hermes folds the summary into it (agent/context_compressor.py).
    const config = `/api/config?${q('default')}`
    const before = (await api.get<{ compression?: Record<string, unknown> }>(`${config}&include_defaults=false`)).compression ?? {}
    await api.put(config, { config: { compression: { ...before, protect_first_n: 0 } } })
    try {
      const { rows, wake } = await backThenSummarized('Hello [[tool: terminal {"command":"echo hi"}]]')
      // Hermes shows it without the summary, unmarked and without its notes. The Umbrel image keeps both,
      // and gives it back as what it said.
      expect(holdsSummary(wake)).toBe(true)
      expect(wake.display_content).toMatch(/^\[ASYNC DELEGATION/)
      if (UMBREL_IMAGE) expect([wake.display_kind, wake.content]).toEqual(['async_delegation_complete', wake.display_content])
      else {
        expect(wake.display_kind, fixed('folded-wakes')).toBeFalsy()
        expect(wake.content).not.toMatch(/^\[ASYNC DELEGATION/)
      }
      readsBack(rows, wake)
    } finally {
      await api.put(config, { config: { compression: { ...before, protect_first_n: before.protect_first_n ?? 3 } } })
    }
  })
})

describe('the task list Hermes reads the model again', () => {
  it('is never yours, saved on its own in the middle of a reply or put after a message of yours', async () => {
    const { runtime, stored } = await newChat(socket)
    const todos = [
      { id: '1', content: 'Shortlist hotels', status: 'in_progress' },
      { id: '2', content: 'Book the train', status: 'pending' },
    ]
    const asked = [
      'Hello [[say: Hi]]',
      `Plan our weekend ${toolsTag([{ name: 'todo', args: { todos } }])} [[say: ${LONG}]]`,
      'Good [[say: Yes]]',
      // Hermes summarizes the chat before this reply's next step...
      'And if it rains? [[tool: terminal {"command":"sleep 2"}]] [[tokens: 230000 once]]',
      `Tell me more [[say: ${LONG}]]`,
      'Lovely [[say: Isn’t it?]] [[tokens: 230000]]',
      // ...and as this message comes in. Where the dashboard keeps the chat, the list goes on the end of it.
      'Book it [[say: Booked]]',
    ]
    for (const text of asked) await turn(socket, runtime, text)
    const path = `/api/sessions/${stored}/messages?${q('default')}&order=latest&limit=500&include_compacted=true`
    const rows = (await api.get<{ messages: (Row & SavedRow)[] }>(path)).messages
    const note = rows.find((r) => r.content?.startsWith('[Your active task list was preserved'))
    expect(note && !note.display_kind, fixed('Notes to the model')).toBe(true)
    expect(rows.flatMap((r) => yoursOf(r) ?? []).map(withoutTasks)).toEqual(asked)
  })
})

describe('a chat open in two places', () => {
  it('tells the other one a turn began, by when its message is saved', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'First [[say: One]]')
    const other = await connect()
    try {
      // How chats.ts attaches to a chat it opens.
      const resumed = await other.request('session.resume', { session_id: stored, profile: 'default', source: 'desktop', omit_messages: true, lazy: true })
      expect(resumed.session_id).toBe(runtime)

      await socket.request('prompt.submit', { session_id: runtime, text: 'Sent from here [[slow: 50]] [[say: Two]]', profile: 'default' })
      await other.event('message.start', runtime)
      // The event says nothing of the message; the saved chat has it by then. A gateway Hermes saves it
      // once the agent's ready to answer, before its first words (chats.ts looks again until it's there).
      if (GATEWAY) await other.event('message.delta', runtime)
      expect((await history(stored)).at(-1)).toMatchObject({ role: 'user', content: 'Sent from here [[slow: 50]] [[say: Two]]' })
      const done = await other.event('message.complete', runtime)
      expect(done.payload).toMatchObject({ text: 'Two', persisted_turn: { user_row_id: expect.any(Number) } })
    } finally {
      other.close()
    }
  })
})

describe('a reply under way', () => {
  const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i + 1}`).join(' ')
  /** The reply as the app puts it together from what streams in (src/state/chats.ts). */
  const streamed = (socket: Socket, runtime: string, from = 0) =>
    socket.events
      .slice(from)
      .filter((e) => e.type === 'message.delta' && e.session_id === runtime)
      .map((e) => (e.payload as { text?: string }).text ?? '')
      .join('')

  it('shows a device that opens it mid-reply the steps and the text so far, then the rest', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'First [[say: One]]')
    const from = socket.events.length
    const reply = words(30)
    const steps = toolsTag([{ name: 'terminal', args: { command: 'echo step-one-found' } }])
    await socket.request('prompt.submit', { session_id: runtime, text: `Look ${steps} [[slow: 150]] [[say: ${reply}]]`, profile: 'default' })
    await socket.until('the step', () => socket.events.slice(from).find((e) => e.type === 'tool.complete' && e.session_id === runtime))
    await socket.until('some of the reply', () => (streamed(socket, runtime, from).split(' ').length >= 5 ? true : undefined))

    const other = await connect()
    try {
      // How chats.ts opens a chat: its saved rows, then attach.
      const rows = await history(stored)
      const asked = rows.findLastIndex((r) => r.role === 'user')
      expect(rows[asked]?.content).toContain('Look')
      // The step so far is saved, with what it found.
      expect(rows.slice(asked + 1).some((r) => r.role === 'tool' && String(r.content).includes('step-one-found'))).toBe(true)
      const at = other.events.length
      const resumed = await other.request('session.resume', { session_id: stored, profile: 'default', source: 'desktop', omit_messages: true, lazy: true })
      expect(resumed.running || ['working', 'streaming', 'starting'].includes(resumed.status)).toBe(true)
      // The text so far, from its start (not just what streams from now on).
      const sofar = String(resumed.inflight?.assistant ?? '').trim()
      expect(sofar.startsWith('w1 w2 w3')).toBe(true)
      expect(reply.startsWith(sofar)).toBe(true)

      // Then the rest, live: together, the whole reply once.
      const done = await other.until('the reply', () =>
        other.events.slice(at).find((e) => e.type === 'message.complete' && e.session_id === resumed.session_id),
      )
      expect((done.payload as { text?: string }).text).toBe(reply)
      const rest = streamed(other, resumed.session_id, at).trim()
      expect(reply.endsWith(rest)).toBe(true)
      // Nothing between what it had and what streamed after.
      const seen = new Set([...sofar.split(' '), ...rest.split(' ')])
      expect(reply.split(' ').filter((w) => !seen.has(w))).toEqual([])
    } finally {
      other.close()
    }
  })

  it('picks up after the connection drops mid-reply, missing nothing and repeating nothing', async () => {
    const mine = await connect()
    try {
      const { runtime, stored } = await newChat(mine)
      const from = mine.events.length
      const reply = words(40)
      await mine.request('prompt.submit', { session_id: runtime, text: `Go [[slow: 120]] [[say: ${reply}]]`, profile: 'default' })
      await mine.until('some of the reply', () => (streamed(mine, runtime, from).split(' ').length >= 5 ? true : undefined))
      mine.drop()
      await sleep(1500)
      await mine.redial()
      // What the app does on a redial: attach again to the chats it shows, by their saved id (src/state/chats.ts reattach).
      const again = (await mine.request('session.resume', { session_id: stored, profile: 'default', source: 'desktop', omit_messages: true, lazy: true }))
        .session_id as string
      const done = await mine.until('the reply', () =>
        mine.events.slice(from).find((e) => e.type === 'message.complete' && (e.session_id === runtime || e.session_id === again)),
      )
      expect((done.payload as { text?: string }).text).toBe(reply)
      // Every word once, in order: what was missed while away was replayed.
      expect(streamed(mine, runtime, from) + (again === runtime ? '' : streamed(mine, again, from))).toBe(reply)
    } finally {
      mine.close()
    }
  })
})

describe('coming back to a chat', () => {
  it('resumes a stored chat lazily under a new runtime id', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'Hello [[say: Hi]]')
    await socket.request('session.close', { session_id: runtime })

    const resumed = await socket.request('session.resume', { session_id: stored, profile: 'default', source: 'desktop', omit_messages: true, lazy: true })
    expect(resumed.session_id).toEqual(expect.any(String))
    expect(resumed.running === undefined || typeof resumed.running === 'boolean').toBe(true)
    expect(resumed.info).toMatchObject({ model: expect.any(String) })

    const next = await turn(socket, resumed.session_id, 'Again [[say: Hi again]]')
    expect(next.payload?.text).toBe('Hi again')
  })

  it('reads a chat back compressed through Murmur, the same rows either way', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, `Say it at length [[say: ${'All the words of a long answer. '.repeat(80)}]]`)
    const path = `${MURMUR}/hermes/api/sessions/${stored}/messages?${q('default')}&order=latest&limit=500`
    const br = await fetch(path, { headers: { 'accept-encoding': 'br, gzip' } })
    const gzip = await fetch(path, { headers: { 'accept-encoding': 'gzip' } })
    const plain = await fetch(path, { headers: { 'accept-encoding': 'identity' } })
    expect(br.headers.get('content-encoding')).toBe('br')
    expect(gzip.headers.get('content-encoding')).toBe('gzip')
    expect(plain.headers.get('content-encoding')).toBeNull()
    expect(br.headers.get('vary')).toMatch(/accept-encoding/i)
    const rows = await plain.json()
    expect(await br.json()).toEqual(rows)
    expect(await gzip.json()).toEqual(rows)
    expect(rows.messages.at(-1).content).toContain('All the words')
  })

  it('opens a long chat without bringing all of it over the socket', async () => {
    // A phone opening a long chat reads its newest page over REST and attaches without the rest (chats.ts resume).
    const { runtime, stored } = await newChat(socket)
    const long = 'word '.repeat(4000).trim()
    for (const n of [1, 2, 3, 4, 5]) await turn(socket, runtime, `Turn ${n} [[say: ${long}]]`)
    await whenIdle(() => socket.request('session.close', { session_id: runtime }))
    const other = await connect()
    try {
      const resumed = await other.request('session.resume', { session_id: stored, profile: 'default', source: 'desktop', omit_messages: true, lazy: true })
      // The chat is 100 KB; opening it brings back a few.
      expect(JSON.stringify(resumed).length).toBeLessThan(20_000)
      const page = await api.get<{ messages: Row[] }>(`/api/sessions/${stored}/messages?${q('default')}&order=latest&limit=4`)
      expect(page.messages).toHaveLength(4)
    } finally {
      other.close()
    }
  })

  it('reads a long chat back a page at a time, each page counted back from the end', async () => {
    const { runtime, stored } = await newChat(socket)
    for (const n of [1, 2, 3]) await turn(socket, runtime, `Turn ${n} [[say: Reply ${n}]]`)
    const page = (offset: number) =>
      api.get<{ messages: Row[]; pagination: { returned: number } }>(`/api/sessions/${stored}/messages?${q('default')}&order=latest&limit=4&offset=${offset}`)
    const newest = await page(0)
    const older = await page(4)
    // A full page may have older rows behind it; a short one is the start of the chat.
    expect(newest.pagination.returned).toBe(4)
    expect(older.pagination.returned).toBe(2)
    const ids = (p: { messages: Row[] }) => p.messages.map((r) => r.id).sort((a, b) => a - b)
    expect(ids(older).at(-1)).toBeLessThan(ids(newest)[0])
    // Its newest message alone: how an open tells whether anything was saved since it read the chat (chats.ts missed).
    const last = await api.get<{ messages: Row[] }>(
      `/api/sessions/${stored}/messages?${q('default')}&order=latest&limit=1&include_compacted=true&inline_images=false`,
    )
    expect(last.messages.map((r) => r.id)).toEqual([ids(newest).at(-1)])
    expect([...older.messages, ...newest.messages].map((r) => r.content).sort()).toEqual(
      ['Reply 1', 'Reply 2', 'Reply 3', 'Turn 1 [[say: Reply 1]]', 'Turn 2 [[say: Reply 2]]', 'Turn 3 [[say: Reply 3]]'],
    )
  })

  it('summarizes a chat that has filled the model’s context, and still reads every message back', async () => {
    const { runtime, stored } = await newChat(socket)
    // Long enough to outgrow the recent messages Hermes keeps word for word (about 38K tokens here).
    const asked = Array.from({ length: 16 }, (_, n) => `Turn ${n + 1}: ${'All the words of a long message. '.repeat(600)}[[say: Reply ${n + 1}]]`)
    for (const text of asked) await turn(socket, runtime, text)
    const before = socket.events.length
    // The model says the chat has filled its context (Hermes takes 256K for a model it can't look up).
    await turn(socket, runtime, 'Fill it [[say: Full]] [[tokens: 230000]]')
    const done = await turn(socket, runtime, 'And now? [[say: Done]]')
    expect(done.payload?.text).toBe('Done')
    // Hermes says it's summarizing while it does, and when it's done. (A gateway Hermes summarizes a
    // chat that's already full before the turn starts, and says nothing of it to the chat's viewers:
    // the summary shows once the chat's read again.)
    const kinds = socket.events
      .slice(before)
      .filter((e) => e.session_id === runtime && e.type === 'status.update')
      .map((e) => (e.payload as { kind?: string }).kind)
    if (!GATEWAY) {
      expect(kinds).toContain('compacting')
      expect(kinds.lastIndexOf('compacted')).toBeGreaterThan(kinds.indexOf('compacting'))
    }

    // Read the way the app reads it: every message is still there, the summary among them once.
    const path = `/api/sessions/${stored}/messages?${q('default')}&order=latest&limit=500&include_compacted=true`
    const rows = (await api.get<{ messages: Row[] }>(path)).messages
    const yours = rows.filter((r) => isYours(r)).map((r) => r.display_content ?? r.content)
    expect(yours).toEqual([...asked, 'Fill it [[say: Full]] [[tokens: 230000]]', 'And now? [[say: Done]]'])
    expect(rows.filter((r) => holdsSummary(r))).toHaveLength(1)
    // Read the way it was before, the summarized messages were missing.
    const active = (await api.get<{ messages: Row[] }>(path.replace('&include_compacted=true', ''))).messages
    expect(active.filter((r) => isYours(r)).length).toBeLessThan(yours.length)
  })

  it('never says a chat was summarized when Hermes refuses to', async () => {
    const { runtime, stored } = await newChat(socket)
    // All of it fits in the recent messages Hermes keeps word for word: a summary would only add to it.
    await turn(socket, runtime, 'Fill it [[say: Full]] [[tokens: 230000]]')
    const before = socket.events.length
    await turn(socket, runtime, 'And now? [[say: Done]]')
    const kinds = socket.events
      .slice(before)
      .filter((e) => e.session_id === runtime && e.type === 'status.update')
      .map((e) => (e.payload as { kind?: string }).kind)
    expect(kinds).toContain('compacting')
    expect(kinds).not.toContain('compacted')
    const rows = (await api.get<{ messages: Row[] }>(`/api/sessions/${stored}/messages?${q('default')}&order=latest&limit=500&include_compacted=true`)).messages
    expect(rows.filter((r) => holdsSummary(r))).toHaveLength(0)
  })

  it('refuses an unknown runtime id with code 4001, which the app re-attaches on', async () => {
    const error = await socket.failure('prompt.submit', { session_id: 'deadbeef', text: 'hi' })
    expect(error.code).toBe(4001)
  })

  it('lists chats with what the agent page and sidebar read', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'List me [[say: Listed]]')
    const { sessions } = await socket.request<{ sessions: Record<string, unknown>[] }>('session.list', { profile: 'default', limit: 50 })
    const row = sessions.find((s) => s.id === stored || s.resolved_id === stored)
    // (Where it was started from: no label in Murmur's lists either way, see sourceLabel.)
    expect(row).toMatchObject({ title: expect.any(String), started_at: expect.any(Number), message_count: 2, source: GATEWAY ? 'local' : 'desktop' })

    const rest = await api.get(`/api/sessions?${q('default')}&limit=60&order=recent`)
    expect(rest.sessions.find((s: { id: string }) => s.id === stored)).toMatchObject({ last_active: expect.any(Number) })
  })

  it('finds chats by what was said in them', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'The word is periwinkle [[say: Got it]]')
    const { results } = await api.get(`/api/sessions/search?q=periwinkle&${q('default')}&limit=15&exclude_sources=cron,bot_room`)
    const hit = results.find((r: { session_id?: string; id?: string }) => (r.session_id ?? r.id) === stored)
    expect(hit).toBeDefined()
    expect(hit.snippet ?? hit.preview).toContain('periwinkle')
    // Not which message, but its words around the match, marked, and who said them: the chat opens at the one that holds them.
    expect(hit).toMatchObject({ snippet: expect.stringContaining('>>>periwinkle<<<'), role: 'user' })
  })

  it('keeps how far a chat has been read, for every device and Hermes Desktop, without moving it', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'Hi [[say: Hi]]')
    const row = async () => {
      const { sessions } = await api.get(`/api/sessions?${q('default')}&limit=20&order=recent`)
      return sessions.find((s: { id: string }) => s.id === stored) as { unread?: boolean; last_read_at?: number | null; last_active: number }
    }
    // Marked the way Desktop marks it, against the chat's revision.
    const { runtime_revision } = await api.get(`/api/sessions/${stored}/mutation-snapshot?${q('default')}`)
    await api.patch(`/api/sessions/${stored}`, { unread: true, profile: 'default', request_id: `unread-${stored}`, expected_revision: runtime_revision })
    expect(await row()).toMatchObject({ unread: true })

    const before = await row()
    const heard = socket.events.length
    await clearUnread(stored, 'default')
    const read = await row()
    expect(read).toMatchObject({ unread: false })
    // How far, in Hermes's own time: past the chat's last move. Reading it doesn't move it up the list.
    expect(read.last_read_at).toBeGreaterThanOrEqual(read.last_active)
    expect(read.last_active).toBe(before.last_active)
    // And every other device hears that the lists changed, so it can look.
    await socket.until('word that the lists changed', () => socket.events.slice(heard).find((e) => e.type === 'sessions.changed'))

    // What comes after it is new again, everywhere.
    await turn(socket, runtime, 'Again [[say: Again]]')
    const later = await row()
    expect(later.unread).toBe(true)
    expect(later.last_active).toBeGreaterThan(later.last_read_at!)
  })

  it('reads as read here once it’s been read on another device, listed or hidden', async () => {
    const listed = await newChat(socket)
    await turn(socket, listed.runtime, 'Hi [[say: Hi]]')
    const hidden = await newChat(socket)
    await turn(socket, hidden.runtime, 'Hi [[say: Hi]]')
    const snapshot = await api.call('GET', `/api/sessions/${hidden.stored}/mutation-snapshot?${q('default')}`)
    const fence =
      snapshot.status === 200 ? { request_id: `hide-${hidden.stored}`, expected_revision: snapshot.body.runtime_revision } : {}
    // Hidden as the main chat is: Hermes's lists leave it out.
    await api.patch(`/api/sessions/${hidden.stored}`, { hidden: true, profile: 'default', ...fence })
    // When each last moved, as the lists and the roster have it.
    const at = async (id: string) => ((await api.get(`/api/sessions/${id}?${q('default')}`)).last_activity_at as number) * 1000

    // This device has looked at neither since Murmur first ran here.
    useSeen.setState((s) => ({ seen: {}, since: Object.fromEntries([...Object.keys(s.since), ''].map((k) => [k, 0])) }))
    const looksNew = (id: string, when: number) => isUnread(useSeen.getState(), id, when)
    const [listedAt, hiddenAt] = [await at(listed.stored), await at(hidden.stored)]
    expect(looksNew(listed.stored, listedAt)).toBe(true)
    expect(looksNew(hidden.stored, hiddenAt)).toBe(true)

    // Both are read on the phone.
    await clearUnread(listed.stored, 'default')
    await clearUnread(hidden.stored, 'default')

    // The list says how far, for the one it lists; the other is asked about, as the roster does.
    await fetchChatRows('default', 20)
    expect(looksNew(listed.stored, listedAt)).toBe(false)
    expect(looksNew(hidden.stored, hiddenAt)).toBe(true)
    await askRead([{ id: hidden.stored, at: hiddenAt, agent: 'default' }])
    expect(looksNew(hidden.stored, hiddenAt)).toBe(false)
  })

  it('reports a chat’s cost fields', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'Hi [[say: Hi]]')
    const session = await api.get(`/api/sessions/${stored}?${q('default')}`)
    expect(session).toHaveProperty('estimated_cost_usd')
    expect(session).toHaveProperty('cost_status')
  })
})

describe('changing a chat', () => {
  it('edits and resends from a row, dropping what came after', async () => {
    const { runtime, stored } = await newChat(socket)
    const first = await turn(socket, runtime, 'First [[say: One]]')
    await turn(socket, runtime, 'Second [[say: Two]]')
    await whenIdle(() =>
      socket.request('prompt.submit', {
        session_id: runtime,
        text: 'First, edited [[say: Edited]]',
        truncate_before_row_id: first.payload!.persisted_turn!.user_row_id,
        confirm_truncate: true,
        confirm_empty_truncate: true,
      }),
    )
    await socket.until('the edited turn', () => socket.of(runtime).filter((e) => e.type === 'message.complete').length === 3 || undefined)
    expect((await history(stored)).map((r) => r.content)).toEqual(['First, edited [[say: Edited]]', 'Edited'])
  })

  it('asks a message with a picture again in its place, the picture queued again by where it is', async () => {
    const { runtime, stored } = await newChat(socket)
    const dot = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const image = await socket.request('image.attach_bytes', { session_id: runtime, content_base64: dot, filename: 'dot.png' })
    const failed = await turn(socket, runtime, 'What is this? [[fail]]')
    expect(failed.payload).toMatchObject({ status: 'error' })
    // A picture never sent can be taken off again: what Try again does before queueing it once more.
    expect(await socket.request('image.detach', { session_id: runtime, path: '/nowhere.png' })).toMatchObject({ detached: false })
    await whenIdle(() => socket.request('image.attach', { session_id: runtime, path: image.path }))
    await whenIdle(() =>
      socket.request('prompt.submit', {
        session_id: runtime,
        text: 'What is this? [[say: A dot]]',
        truncate_before_row_id: failed.payload!.persisted_turn!.user_row_id,
        confirm_truncate: true,
        confirm_empty_truncate: true,
      }),
    )
    await socket.until('the second try', () => socket.of(runtime).filter((e) => e.type === 'message.complete').length === 2 || undefined)
    const rows = await history(stored)
    const picture = GATEWAY
      ? expect.stringMatching(new RegExp(`@image:\\S+${saved(image.path).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
      : expect.stringContaining(`@image:${image.path}`)
    expect(rows.filter((r) => r.role === 'user')).toEqual([expect.objectContaining({ content: picture })])
    // The agent's own turn (not the chat being named, which is told only the words).
    const asked = (await modelRequests()).filter((r) => r.body.tools?.length && JSON.stringify(r.body.messages ?? '').includes('[[say: A dot]]'))
    expect(JSON.stringify(asked.at(-1)!.body.messages.at(-1))).toMatch(told(image.path))
    if (!GATEWAY) return
    // Where a gateway Hermes keeps it is where a picture read back from the chat is queued again from.
    const kept = /@image:(\S+)/.exec(String(rows.find((r) => r.role === 'user')!.content))![1]
    expect(await whenIdle(() => socket.request('image.attach', { session_id: runtime, path: kept }))).toMatchObject({ attached: true })
    expect(await socket.request('image.detach', { session_id: runtime, path: kept })).toMatchObject({ detached: true })
  })

  /**
   * Where a picture sent from `path` is in the chat it went to: there, on any Hermes but one whose
   * gateway keeps its chats, which keeps its own copy under the same name (documents/native-inputs).
   */
  const saved = (path: string) => (GATEWAY ? `/${path.split('/').pop()}` : path)

  /** And as the agent is told of it: since Hermes 1.1, by a short name of words in place of its own. */
  const told = (path: string) => new RegExp(`${saved(path).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}|/documents/files/[a-z-]+\\.png`)

  /** Undo as the app does it (src/state/chats.ts undo): by name, or on a gateway, back to before your last message. */
  async function undo(runtime: string, stored: string) {
    if (!GATEWAY) return whenIdle(() => socket.request<{ removed?: number }>('session.undo', { session_id: runtime }))
    const row = (await history(stored)).findLast((r) => r.role === 'user')!.id
    await whenIdle(() => socket.wire()!.rewind(runtime, row))
    return { removed: 1 }
  }

  it('undoes the last turn', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'Keep [[say: Kept]]')
    await turn(socket, runtime, 'Drop [[say: Dropped]]')
    const undone = await undo(runtime, stored)
    expect(undone.removed).toBeGreaterThan(0)
    expect((await history(stored)).map((r) => r.content)).toEqual(['Keep [[say: Kept]]', 'Kept'])
  })

  it('undoes a turn with a picture, and the picture goes with it', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'Keep [[say: Kept]]')
    const dot = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const image = await socket.request('image.attach_bytes', { session_id: runtime, content_base64: dot, filename: 'dot.png' })
    await turn(socket, runtime, 'What is this? [[say: A dot]]')
    expect((await history(stored)).some((r) => String(r.content).includes(saved(image.path)))).toBe(true)
    await undo(runtime, stored)
    expect((await history(stored)).map((r) => r.content)).toEqual(['Keep [[say: Kept]]', 'Kept'])
    // And it isn't sent again with the next message.
    await turn(socket, runtime, 'Next [[say: Next]]')
    const asked = (await modelRequests()).filter((r) => r.body.tools?.length && JSON.stringify(r.body.messages ?? '').includes('Next [[say: Next]]'))
    expect(JSON.stringify(asked.at(-1)!.body.messages)).not.toMatch(told(image.path))
  })

  it('reacts to the newest answer, and keeps the reaction on its row', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'Hi [[say: Hi]]')
    const reacted = await socket.request('message.react', { session_id: runtime, newest_role: 'assistant', emoji: '👍' })
    expect(reacted).toMatchObject({ row_id: expect.any(Number), reactions: [expect.objectContaining({ emoji: '👍' })] })
    const row = (await history(stored)).find((r) => r.id === reacted.row_id)
    expect(row?.display_metadata?.reactions).toContainEqual(expect.objectContaining({ emoji: '👍' }))
  })

  it('branches a stored chat into a new one', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'Fork me [[say: Forked]]')
    // As continueHere copies it (src/state/chats.ts): by name, or on a gateway, through its own copying.
    const copy = GATEWAY
      ? (await socket.wire()!.branch(runtime, undefined)).branched_session_id!
      : (await socket.request('session.branch_stored', { profile: 'default', parent_session_id: stored, source: 'desktop' })).stored_session_id
    expect(copy).toEqual(expect.any(String))
    expect((await history(copy)).map((r) => r.content)).toContain('Forked')
  })

  describe('carrying a chat on in a new one', () => {
    /** A chat of three turns, the second of which runs a command, and the row its second reply is saved in. */
    async function threeTurns() {
      const { runtime, stored } = await newChat(socket)
      await turn(socket, runtime, 'One [[say: First]]')
      await turn(socket, runtime, 'Two [[tool: terminal {"command":"echo CARRIED-$((40+2))"}]]')
      await turn(socket, runtime, 'Three [[say: Third]]')
      const rows = await history(stored)
      const reply = rows.find((r) => r.role === 'assistant' && r.content === '[[tool done]]')!
      return { runtime, stored, rows, reply }
    }
    const shape = (rows: Row[]) => rows.map((r) => `${r.role}${r.tool_calls?.length ? '+calls' : ''}`)

    it('copies it up to a reply, steps and what they found too, and leaves the original alone', async () => {
      const { stored, rows, reply } = await threeTurns()
      const copy = await copyChat(stored, 'default', reply.id)
      expect(copy.id).toMatch(/^\d{8}_\d{6}_[0-9a-f]{6}$/)
      const copied = await history(copy.id)
      expect(shape(copied)).toEqual(['user', 'assistant', 'user', 'assistant+calls', 'tool', 'assistant'])
      expect(copied.map((r) => r.content)).toEqual(rows.slice(0, 6).map((r) => r.content))
      expect(copied.find((r) => r.role === 'tool')!.content).toContain('CARRIED-42')
      // When each thing was said comes with it: what tells the copied part from what's said next.
      expect(copied.map((r) => r.timestamp)).toEqual(rows.slice(0, 6).map((r) => r.timestamp))
      // Hermes keeps where it came from, and it starts unnamed, made now.
      const row = await api.get(`/api/sessions/${copy.id}?${q('default')}`)
      expect(JSON.parse(row.model_config)).toMatchObject({ _branched_from: stored })
      expect(row).toMatchObject({ title: null, source: 'desktop' })
      expect(row.started_at * 1000).toBeGreaterThan(Math.max(...copied.map((r) => r.timestamp)) * 1000)
      expect((await history(stored)).map((r) => [r.id, r.content])).toEqual(rows.map((r) => [r.id, r.content]))

      // Carried on, the agent still has what its step found.
      const resumed = await socket.request('session.resume', { session_id: copy.id, profile: 'default', source: 'desktop' })
      await turn(socket, resumed.session_id, 'What did it print? [[say: Asked in the copy]]')
      const asked = (await modelRequests()).filter((r) => r.body.tools?.length && JSON.stringify(r.body.messages).includes('Asked in the copy')).at(-1)!
      expect(JSON.stringify(asked.body.messages)).toContain('CARRIED-42')
      expect(asked.body.messages.some((m: { tool_calls?: unknown[] }) => m.tool_calls?.length)).toBe(true)
      expect((await history(stored)).length).toBe(rows.length)
    })

    it('names the copy after the chat it came from, and its first message gives it a name of its own', async () => {
      const { stored, reply } = await threeTurns()
      // (Named by the model once its first reply was in.)
      const title = (await api.get(`/api/sessions/${stored}?${q('default')}`)).title
      const first = await copyChat(stored, 'default', reply.id)
      const second = await copyChat(stored, 'default', reply.id)
      const stem = String(title).replace(/ #\d+$/, '')
      const one = await nameCopy(first.id, 'default', first.from)
      const two = await nameCopy(second.id, 'default', second.from)
      expect(one).toMatch(new RegExp(`^${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} #\\d+$`))
      expect(two).toMatch(/ #\d+$/)
      expect(two).not.toBe(one)
      // Let go of, Hermes names the chat from what's said next.
      const snapshot = await api.get(`/api/sessions/${first.id}/mutation-snapshot?${q('default')}`)
      await api.patch(`/api/sessions/${first.id}`, { title: '', profile: 'default', request_id: `release-${first.id}`, expected_revision: snapshot.runtime_revision })
      expect((await api.get(`/api/sessions/${first.id}?${q('default')}`)).title).toBeNull()
      const resumed = await socket.request('session.resume', { session_id: first.id, profile: 'default', source: 'desktop' })
      await turn(socket, resumed.session_id, 'A new direction [[say: Sure]]')
      // (Said in the chat's info on a gateway Hermes, as a title on the dashboard.)
      const named = (e: { type: string; payload?: unknown }) =>
        GATEWAY ? e.type === 'session.info' && !!(e.payload as { title?: unknown }).title : e.type === 'session.title'
      await socket.until('a name of its own', () => socket.of(resumed.session_id).find(named) || undefined, 30_000)
      expect((await api.get(`/api/sessions/${first.id}?${q('default')}`)).title).toEqual(expect.any(String))
    })

    it('won’t cut at a row the chat doesn’t have', async () => {
      const { stored } = await threeTurns()
      await expect(copyChat(stored, 'default', 987_654_321)).rejects.toBeInstanceOf(ContinueError)
    })

    // Why it's done through export and import: Hermes's own copies leave the steps behind,
    // and the one that keeps them isn't on this socket. If any of these change, copyChat can use it.
    it.skipIf(GATEWAY)('Hermes’s own copies keep only what was said', async () => {
      const { runtime, stored } = await threeTurns()
      const cut = await socket.request('session.branch', { session_id: runtime, count: 4 })
      expect(shape(await history(cut.stored_session_id))).toEqual(['user', 'assistant', 'user', 'assistant'])
      const whole = await socket.request('session.branch_stored', { profile: 'default', parent_session_id: stored, source: 'desktop' })
      await turn(socket, whole.session_id, 'Go on [[say: Going on]]')
      const rows = await history(whole.stored_session_id)
      expect(rows.some((r) => r.role === 'tool' || r.tool_calls?.length)).toBe(false)
      expect(rows.map((r) => r.content)).toContain('Third')
    })

    it.skipIf(GATEWAY)('has no session.mutate on the dashboard’s socket', async () => {
      const { stored, reply } = await threeTurns()
      const refused = await socket.failure('session.mutate', { session_id: stored, request_id: `mutate-${stored}`, expected_revision: 0, expected_generation: 0, operation: 'branch', payload: { through_message_id: reply.id } })
      expect(refused.code).toBe(-32601)
    })

    it.runIf(GATEWAY)('is cut by Hermes itself on a gateway, keeping the chat’s own thinking, named after the chat it came from', async () => {
      const { runtime, stored, rows, reply } = await threeTurns()
      // Thinking harder in this chat alone.
      await socket.request('config.set', { session_id: runtime, profile: 'default', key: 'reasoning', value: 'high' })
      const title = String((await api.get(`/api/sessions/${stored}?${q('default')}`)).title)
      const made = (await branchChat(socket.wire()!, runtime, reply.id, title))!
      const copied = await history(made.id)
      expect(shape(copied)).toEqual(['user', 'assistant', 'user', 'assistant+calls', 'tool', 'assistant'])
      expect(copied.map((r) => r.timestamp)).toEqual(rows.slice(0, 6).map((r) => r.timestamp))
      expect(JSON.parse((await api.get(`/api/sessions/${made.id}?${q('default')}`)).model_config)).toMatchObject({ _branched_from: stored })
      const opened = await socket.request('session.resume', { session_id: made.id, profile: 'default', omit_messages: true })
      expect(opened.info).toMatchObject({ reasoning_effort: 'high' })
      // Murmur's name for it till its first message names it, as for a copy.
      const stem = title.replace(/ #\d+$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      expect(await nameCopy(made.id, 'default', made.from)).toMatch(new RegExp(`^${stem} #\\d+$`))
      // (A copy taken in through import starts at the agent's own: why it's cut this way here.)
      const imported = await copyChat(stored, 'default', reply.id)
      const other = await socket.request('session.resume', { session_id: imported.id, profile: 'default', omit_messages: true })
      expect(other.info.reasoning_effort).not.toBe('high')
      expect((await history(stored)).length).toBe(rows.length)
    })

    it.runIf(GATEWAY)('is cut at a whole reply while a turn runs in the chat (left to a copy before 1.0.7), and not at a row it doesn’t have', async () => {
      const { runtime, rows } = await threeTurns()
      await expect(branchChat(socket.wire()!, runtime, 987_654_321, '')).rejects.toBeInstanceOf(ContinueError)
      const before = socket.events.length
      await socket.request('prompt.submit', { session_id: runtime, profile: 'default', text: 'Slowly [[slow: 300]] [[say: one two three four five six]]' })
      await socket.until('the reply under way', () => socket.events.slice(before).find((e) => e.type === 'message.delta' && e.session_id === runtime), 60_000)
      const last = (await history(runtime)).findLast((r) => r.role === 'assistant')!
      const made = await branchChat(socket.wire()!, runtime, last.id, '')
      if (olderThan(HERMES.version, '1.0.7')) expect(made).toBeUndefined()
      // From 1.0.7 Hermes branches a chat whose turn is still running, up to a reply that's whole: none of the running turn comes along.
      else expect((await history(made!.id)).map((r) => r.timestamp)).toEqual(rows.filter((r) => r.id <= last.id).map((r) => r.timestamp))
      await socket.until('the reply', () => socket.events.slice(before).find((e) => e.type === 'message.complete' && e.session_id === runtime), 60_000)
    })

    it.runIf(GATEWAY)('the gateway’s own copy keeps the steps, cut at a reply', async () => {
      const { runtime, rows, reply } = await threeTurns()
      const made = await socket.wire()!.branch(runtime, undefined, reply.id)
      const copied = await history(made.branched_session_id!)
      expect(shape(copied)).toEqual(['user', 'assistant', 'user', 'assistant+calls', 'tool', 'assistant'])
      expect(copied.map((r) => r.content)).toEqual(rows.slice(0, 6).map((r) => r.content))
    })
  })

  it('runs a slash command', async () => {
    const { runtime } = await newChat(socket)
    const result = await socket.request('slash.exec', { session_id: runtime, command: '/help', profile: 'default' }).catch((e) => e)
    // Hermes either runs it here, or (4018) points the app to command.dispatch.
    if (result instanceof Error) expect((result as { code?: number }).code).toBe(4018)
    else expect(result).toHaveProperty('output')
  })

  it('deletes another agent’s chat on a fresh connection without opening it first', async () => {
    const profile = agentName('delete')
    await socket.request('profiles.create', { name: profile, share_auth: true }, 120_000)
    try {
      const { runtime, stored } = await newChat(socket, profile)
      await turn(socket, runtime, 'Bye [[say: Bye]]', profile)
      await socket.request('session.close', { session_id: runtime })
      const path = `/api/sessions/${stored}/messages?${q(profile)}`
      expect((await api.call('GET', path)).status).toBe(200)
      const fresh = await connect()
      try {
        await whenIdle(() => fresh.request('session.delete', { session_id: stored, profile }))
        expect((await api.call('GET', path)).status).toBe(404)
      } finally {
        fresh.close()
      }
    } finally {
      await removeAgent(profile)
    }
  })

  it('closes and deletes a chat', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'Bye [[say: Bye]]')
    await socket.request('session.close', { session_id: runtime })
    await socket.request('session.delete', { session_id: stored, profile: 'default' })
    await sleep(200)
    expect((await api.call('GET', `/api/sessions/${stored}/messages?${q('default')}`)).status).toBe(404)
  })
})

describe('filing a chat', () => {
  /** The agent's chats as its page lists them (REST, newest first), or only its archived ones. */
  const listed = async (extra = '') =>
    (await api.get(`/api/sessions?${q('default')}&limit=60&order=recent&exclude_sources=cron${extra}`)).sessions as {
      id: string
      title: string | null
      pinned?: boolean
      archived?: boolean
    }[]
  const inSocketList = async (stored: string) => {
    const { sessions } = await socket.request<{ sessions: { id: string; resolved_id?: string }[] }>('session.list', {
      profile: 'default',
      limit: 200,
    })
    return sessions.some((s) => s.id === stored || s.resolved_id === stored)
  }

  it('renames a chat, and refuses a name another of the agent’s chats has', async () => {
    const a = await newChat(socket)
    await turn(socket, a.runtime, 'Name me [[say: Sure]]')
    const b = await newChat(socket)
    await turn(socket, b.runtime, 'Me too [[say: Sure]]')
    const name = `Contract name ${Date.now().toString(36)}`
    await updateChat(a.stored, 'default', { title: name })
    expect((await api.get(`/api/sessions/${a.stored}?${q('default')}`)).title).toBe(name)

    const taken = await updateChat(b.stored, 'default', { title: name }).catch((e: unknown) => e)
    expect(titleTaken(taken)).toBe(true)
  })

  it('says on every row whether it’s pinned, and brings pins along past the list’s window', async () => {
    const pinned = await newChat(socket)
    await turn(socket, pinned.runtime, 'Pin me [[say: Pinned]]')
    for (let i = 0; i < 2; i++) await turn(socket, (await newChat(socket)).runtime, `Newer ${i} [[say: Newer]]`)
    await updateChat(pinned.stored, 'default', { pinned: true })

    const rows = (await api.get(`/api/sessions?${q('default')}&limit=1&order=recent&exclude_sources=cron`)).sessions
    expect(rows.every((r: { pinned?: unknown }) => typeof r.pinned === 'boolean')).toBe(true)
    expect(rows.find((r: { id: string }) => r.id === pinned.stored)).toMatchObject({ pinned: true })

    await updateChat(pinned.stored, 'default', { pinned: false })
    expect((await listed()).find((r) => r.id === pinned.stored)).toMatchObject({ pinned: false })
  })

  it('archives a chat out of the lists and into Archived, and back', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'Archive me [[say: Archived]]')
    await updateChat(stored, 'default', { archived: true })

    expect(await inSocketList(stored)).toBe(false)
    expect((await listed()).some((r) => r.id === stored)).toBe(false)
    expect((await listed('&archived=only')).find((r) => r.id === stored)).toMatchObject({ archived: true })

    await updateChat(stored, 'default', { archived: false })
    expect(await inSocketList(stored)).toBe(true)
    expect((await listed('&archived=only')).some((r) => r.id === stored)).toBe(false)
  })

  it('still finds an archived chat by what was said in it', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'The word is marmalade [[say: Noted]]')
    await updateChat(stored, 'default', { archived: true })
    const { results } = await api.get(
      `/api/sessions/search?q=marmalade&${q('default')}&limit=15&exclude_sources=cron,bot_room`,
    )
    expect(results.some((r: { session_id?: string; id?: string }) => (r.session_id ?? r.id) === stored)).toBe(true)
  })

  it('unpins a chat as it archives it, in one change', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'Both [[say: Both]]')
    await updateChat(stored, 'default', { pinned: true })
    await updateChat(stored, 'default', { archived: true, pinned: false })
    expect((await listed('&archived=only')).find((r) => r.id === stored)).toMatchObject({
      archived: true,
      pinned: false,
    })
    expect((await listed()).some((r) => r.id === stored)).toBe(false)
  })
})
