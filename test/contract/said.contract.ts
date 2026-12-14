// The last thing said in each chat (server/said.ts, the line under a chat's
// name) is read out of Hermes's own chats, since its list of them carries only
// how each one opened. That rests on a few things Hermes does: it hands over
// a chat's newest messages on their own, in reading order, each with an id
// and a time; what the agent said is a message of its own, apart from its
// steps; what a tool returned can be cut down on request; and a chat's place
// in the list moves, by its last activity or its count of messages, whenever
// something is said in it, to the top of that list: so listing the newest few
// is enough to find the ones to read again. Where its list counts the times a
// chat's messages were rewritten or taken back (Hermes 1.0), those are whole
// numbers that only go up; it tags the list as it stands, and says in a few
// bytes that a list it's told the tag of hasn't changed. A deleted chat leaves
// the list, and takes its line; Murmur's server drops one the moment it's told.
// A chat that's added to and put back as it was still stands differently in
// the list, so the line the server had is known for a new reading of the chat
// (its `v`), which is what lets the app tell that from the server being
// behind. And Hermes says who its agents are, so a name that matches none is
// answered for without a look.

import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest'
import { startGateway, stopGateway } from '@/hermes/gateway'
import type { Said } from '@shared/said.ts'
import { api, connect, GATEWAY, MURMUR, newChat, q, sleep, turn, whenIdle, type Socket } from './client'
import { toolsTag } from './fake-model'

let socket: Socket
const modern = Number.parseInt(inject('hermes').version, 10) >= 1

beforeAll(async () => {
  startGateway()
  socket = await connect((r) => (r.method === 'approval' ? { choice: 'once' } : undefined))
})
afterAll(() => {
  socket?.close()
  stopGateway()
})

type Answer = { said: Record<string, Said>; reading: boolean; tag: string }

/**
 * What a list of chats is given, asked until the server's done looking and `done` holds. Asked as the
 * app asks: once because something happened, then with `poll` so the asks during a look or its
 * cooldown don't keep scheduling another. An idle poll after the cooldown can start a fresh look.
 */
async function lines(done: (said: Record<string, Said>) => boolean) {
  let last: unknown
  for (const deadline = Date.now() + 30_000; Date.now() < deadline; await sleep(500)) {
    const res = await fetch(`/murmur/said?agent=default${last === undefined ? '' : '&poll=1'}`)
    expect(res.status).toBe(200)
    last = await res.json()
    const { said, reading } = last as Answer
    if (!reading && done(said)) return last as Answer
  }
  throw new Error(`Never there: ${JSON.stringify(last)}`)
}

type Row = { id?: number; role?: string; content?: unknown; timestamp?: number; tool_calls?: unknown }

/** A chat's newest messages as said.ts asks for them. */
const newest = (chat: string, limit: number, offset = 0) =>
  api.get<{ messages: Row[]; pagination?: { order?: string } }>(
    `/api/sessions/${chat}/messages?${q('default')}&order=latest&limit=${limit}&offset=${offset}&include_compacted=true&inline_images=false&tool_preview_chars=1`,
  )

type Listed = { id: string; last_active?: number; message_count?: number; transcript_revision?: number; rewind_count?: number }

/** An agent's newest chats as said.ts lists them. */
const LIST = (limit: number) => `/api/sessions?${q('default')}&limit=${limit}&order=recent&min_messages=1&exclude_sources=cron,kanban,tool,oneshot`
const listed = async (id: string) => (await api.get<{ sessions: Listed[] }>(LIST(100))).sessions.find((s) => s.id === id)

/** Takes the last exchange back as the app does (src/state/chats.ts undo): by name, or on a gateway, back to before your last message. */
async function undo(runtime: string, stored: string) {
  if (!GATEWAY) return void (await whenIdle(() => socket.request('session.undo', { session_id: runtime })))
  const row = (await newest(stored, 6)).messages.findLast((m) => m.role === 'user')!.id!
  await whenIdle(() => socket.wire()!.rewind(runtime, row))
}

describe('the last thing said in a chat', () => {
  it('is the agent’s reply, as one plain line', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'What size furnace filter do I need? [[say: It takes a **16×25×1** filter.\n\nThere’s one left in the garage.]]')
    const { said } = await lines((s) => s[stored]?.by === 'agent')
    expect(said[stored]).toEqual({
      text: 'It takes a 16×25×1 filter. There’s one left in the garage.',
      at: expect.any(Number),
      by: 'agent',
      // Which reading of the chat it's from (server/said.ts): no part of the line.
      v: expect.any(String),
    })
    expect(Math.abs(said[stored].at - Date.now())).toBeLessThan(5 * 60_000)
  })

  it('follows each new reply and answers with just the tag when nothing changed', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'First [[say: One.]]')
    const first = await lines((s) => s[stored]?.text === 'One.')
    await turn(socket, runtime, 'Second [[say: Two.]]')
    const second = await lines((s) => s[stored]?.text === 'Two.')
    expect(second.said[stored].at).toBeGreaterThan(first.said[stored].at)
    expect(second.tag).not.toBe(first.tag)
    // Told what it has, the app is spared the lot.
    const same = await (await fetch(`/murmur/said?agent=default&have=${second.tag}&poll=1`)).json()
    expect(same).toEqual({ same: true, reading: false, tag: second.tag })
  })

  it('is the reply after its steps, never a step or what a tool returned', async () => {
    const { runtime, stored } = await newChat(socket)
    const steps = toolsTag([
      { name: 'terminal', args: { command: 'seq 1 3000' } },
      { name: 'terminal', args: { command: 'echo a line a tool returned' } },
    ])
    await turn(socket, runtime, `Count for me ${steps} [[say: Counted to three thousand.]]`)
    const { said } = await lines((s) => s[stored]?.by === 'agent')
    expect(said[stored].text).toBe('Counted to three thousand.')
  })

  it('is the person’s own message when the agent chose to say nothing', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'Hello [[say: Hi there.]]')
    await lines((s) => s[stored]?.text === 'Hi there.')
    await turn(socket, runtime, 'Anything new since? [[silent]]')
    const { said } = await lines((s) => s[stored]?.by === 'you')
    expect(said[stored].text).toMatch(/^Anything new since\?/)
  })

  it('goes back to what was said before, when the last exchange is taken back', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'First [[say: One.]]')
    await turn(socket, runtime, 'Second [[say: Two.]]')
    await lines((s) => s[stored]?.text === 'Two.')
    await undo(runtime, stored)
    const { said } = await lines((s) => s[stored]?.text === 'One.')
    expect(said[stored].by).toBe('agent')
  })

  it('says the line it had from a new reading, once an exchange was added and taken back unseen', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'First [[say: One.]]')
    const first = await lines((s) => s[stored]?.text === 'One.')
    // Nothing happens, nothing changes: the same line from the same reading, which the tag says in a few bytes.
    const idle = await lines((s) => s[stored]?.text === 'One.')
    expect(idle.said[stored]).toEqual(first.said[stored])
    // Another exchange, taken back before this server was next asked (as from another device, with the app in a chat).
    await turn(socket, runtime, 'Second [[say: Two.]]')
    await undo(runtime, stored)
    const back = await lines((s) => s[stored]?.text === 'One.' && s[stored].v !== first.said[stored].v)
    // The very message it was: only the reading tells the app the chat was read again.
    expect(back.said[stored]).toEqual({ ...first.said[stored], v: expect.any(String) })
    expect(back.tag).not.toBe(first.tag)
  })

  it('returns an empty, settled answer for a name that matches no agent', async () => {
    const { profiles } = await api.get<{ profiles: { name: string }[] }>('/api/profiles')
    expect(profiles.map((p) => p.name)).toContain('default')
    // server/said.test.ts counts upstream requests for this and for unchanged chats.
    const res = await fetch('/murmur/said?agent=nobody-by-this-name')
    expect([res.status, await res.json()]).toEqual([200, { said: {}, reading: false, tag: expect.any(String) }])
  })

  it('goes with a chat that’s deleted', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'Soon gone [[say: Here for now.]]')
    await lines((s) => !!s[stored])
    // As deleteChat does it.
    await socket.request('session.close', { session_id: runtime })
    await socket.request('session.delete', { session_id: stored, profile: 'default' })
    await lines((s) => !s[stored])
  })

  it('is dropped the moment Murmur’s server is told its chat was deleted, and only by the app', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'Soon gone [[say: Here for now.]]')
    await lines((s) => !!s[stored])
    await socket.request('session.close', { session_id: runtime })
    await socket.request('session.delete', { session_id: stored, profile: 'default' })
    const told = (method: string, origin?: string) =>
      fetch(`/murmur/said?agent=default&chat=${encodeURIComponent(stored)}`, { method, headers: origin ? { origin } : {} })
    // Another site's page can't, and nothing but a delete tells it anything.
    expect((await told('DELETE', 'https://elsewhere.example')).status).toBe(403)
    expect((await told('POST')).status).toBe(405)
    const res = await told('DELETE')
    expect([res.status, await res.json()]).toEqual([200, { ok: true }])
    // Gone from the very next answer, wherever its look has got to.
    const next = (await (await fetch('/murmur/said?agent=default&poll=1')).json()) as Answer
    expect(next.said[stored]).toBeUndefined()
  })
})

describe('what Hermes does that the line is read by', () => {
  it('hands over a chat’s newest messages on their own, in reading order, each with an id and a time', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'First [[say: One.]]')
    await turn(socket, runtime, 'Second [[say: Two.]]')
    const { messages: last } = await newest(stored, 2)
    expect(last.map((m) => [m.role, m.content])).toEqual([
      ['user', expect.stringMatching(/^Second/)],
      ['assistant', 'Two.'],
    ])
    for (const m of last) expect(m).toMatchObject({ id: expect.any(Number), timestamp: expect.any(Number) })
    expect(last[1].id!).toBeGreaterThan(last[0].id!)
    // And the ones before those, counted back from the end.
    const { messages: before } = await newest(stored, 2, 2)
    expect(before.map((m) => [m.role, m.content])).toEqual([
      ['user', expect.stringMatching(/^First/)],
      ['assistant', 'One.'],
    ])
    expect(before[1].id!).toBeLessThan(last[0].id!)
  })

  it('says how a page is ordered: `latest` is the newest messages, still in reading order', async ({ skip }) => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'First [[say: One.]]')
    const { messages, pagination } = await newest(stored, 2)
    // An older Hermes says nothing, and said.ts tells the order from the rows' ids.
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant'])
    if (!modern && pagination?.order === undefined) skip('Older Hermes omits the page order')
    expect(pagination?.order).toBe('latest')
  })

  it('keeps what the agent said apart from its steps, and cuts what a tool returned down when asked', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'Count [[tool: terminal {"command":"seq 1 3000"}]]')
    const { messages } = await newest(stored, 6)
    const result = messages.find((m) => m.role === 'tool')
    expect(result).toBeTruthy()
    // Hermes 1.0 cuts the output down on request. Older versions send it all.
    if (modern) expect(String(result!.content).length).toBeLessThan(600)
    expect(messages.at(-1)).toMatchObject({ role: 'assistant', content: '[[tool done]]' })
    const call = messages.find((m) => m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length)
    expect(call).toBeTruthy()
    expect(String(call!.content ?? '')).toBe('')
  })

  it('moves a chat in its list whenever something is said in it', async () => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'First [[say: One.]]')
    const was = await listed(stored)
    expect(was).toMatchObject({ last_active: expect.any(Number), message_count: expect.any(Number) })
    await turn(socket, runtime, 'Second [[say: Two.]]')
    const now = await listed(stored)
    expect(`${now!.last_active}:${now!.message_count}`).not.toBe(`${was!.last_active}:${was!.message_count}`)
    expect(now!.message_count!).toBeGreaterThan(was!.message_count!)
  })

  it('counts in a chat’s row the times its messages were rewritten or taken back', async ({ skip }) => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'First [[say: One.]]')
    await turn(socket, runtime, 'Second [[say: Two.]]')
    const was = await listed(stored)
    await undo(runtime, stored)
    const now = await listed(stored)
    // Taken back, the chat stands differently in its list one way or another: that's what has it read again.
    const stamp = (row: Listed) => `${row.last_active}:${row.message_count}:${row.transcript_revision ?? ''}/${row.rewind_count ?? ''}`
    expect(stamp(now!)).not.toBe(stamp(was!))
    if (!modern && was!.rewind_count == null) skip('Older Hermes omits take-back counts')
    for (const row of [was!, now!]) {
      expect(Number.isInteger(row.rewind_count)).toBe(true)
      expect(Number.isInteger(row.transcript_revision)).toBe(true)
    }
    expect(now!.transcript_revision!).toBeGreaterThanOrEqual(was!.transcript_revision!)
    expect(now!.rewind_count!).toBeGreaterThan(was!.rewind_count!)
  })

  it('tags its list of chats, and doesn’t send again a list that hasn’t changed', async ({ skip }) => {
    const { runtime, stored } = await newChat(socket)
    await turn(socket, runtime, 'First [[say: One.]]')
    const ask = (tag?: string) => fetch(`${MURMUR}/hermes${LIST(12)}`, { headers: tag ? { 'if-none-match': tag } : {} })
    const first = await ask()
    expect(first.status).toBe(200)
    let tag = first.headers.get('etag')
    await first.arrayBuffer()
    // An older Hermes tags nothing: said.ts is sent every list whole, as before.
    if (!modern && !tag) skip('Older Hermes omits list tags')
    expect(tag).toBeTruthy()
    // (Hermes names a new chat a moment after its first reply, which changes the list once more.)
    for (const deadline = Date.now() + 30_000; ; await sleep(500)) {
      const again = await ask(tag!)
      await again.arrayBuffer()
      if (again.status === 304) break
      expect(again.status).toBe(200)
      expect(Date.now()).toBeLessThan(deadline)
      tag = again.headers.get('etag')!
      expect(tag).toBeTruthy()
    }
    await turn(socket, runtime, 'Second [[say: Two.]]')
    const moved = await ask(tag!)
    expect(moved.status).toBe(200)
    expect(moved.headers.get('etag')).toBeTruthy()
    expect(moved.headers.get('etag')).not.toBe(tag)
    expect(((await moved.json()) as { sessions: Listed[] }).sessions[0].id).toBe(stored)
  })

  it('lists the chat something was just said in first, however old the chat', async () => {
    const top = async () =>
      (await api.get<{ sessions: { id: string }[] }>(`/api/sessions?${q('default')}&limit=1&order=recent&min_messages=1&exclude_sources=cron,kanban,tool,oneshot`))
        .sessions[0]?.id
    const older = await newChat(socket)
    await turn(socket, older.runtime, 'First [[say: One.]]')
    const newer = await newChat(socket)
    await turn(socket, newer.runtime, 'Another [[say: Two.]]')
    expect(await top()).toBe(newer.stored)
    await turn(socket, older.runtime, 'Back here [[say: Three.]]')
    expect(await top()).toBe(older.stored)
    // And the line follows, read from a look that lists only the newest few.
    const { said } = await lines((s) => s[older.stored]?.text === 'Three.')
    expect(said[newer.stored].text).toBe('Two.')
  })
})
