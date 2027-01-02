// "Stop asking in this chat" (src/features/chat-screen/asking.tsx,
// setChatUnasked in src/state/chats.ts): one chat's agent going ahead without
// asking for an OK, as Hermes switches it, reports it and keeps it.

import { afterEach, describe, expect, it } from 'vitest'
import { unaskedOf, type Unasked } from '@/features/chat/asking'
import { GATEWAY, connect, newChat, turn, type Socket } from './client'

let socket: Socket | undefined
afterEach(() => socket?.close())

const risky = (name: string) => `Tidy up [[tool: terminal {"command":"rm -rf /opt/data/contract-${name}"}]]`
type Info = { yolo?: boolean; approval_mode?: string }
type Done = { result: Record<string, unknown> }
const ran = (s: Socket, runtime: string) => s.of(runtime).findLast((e) => e.type === 'tool.complete')!.payload as Done
const asked = (s: Socket) => s.requests.filter((r) => r.method === 'approval').length
/** The switch, as the app throws it. */
const stopAsking = (s: Socket, runtime: string, on: boolean) =>
  s.request<{ value: string; scope: string }>('config.set', { session_id: runtime, key: 'yolo', value: on ? 'on' : 'off', scope: 'session' })
/** What Hermes last said about the chat. */
const said = (s: Socket, runtime: string) => s.of(runtime).findLast((e) => e.type === 'session.info')?.payload as Info | undefined
/**
 * Where a chat stands once Hermes says: opening one answers before its agent
 * is up, with nothing about asking, and `session.info` follows with it.
 */
const stands = (s: Socket, runtime: string) =>
  s.until(`${runtime} to say whether it asks`, () => unaskedOf(said(s, runtime)))
/**
 * Waits for the chat to say this. Hermes says it after a switch in a
 * `session.info` of its own, which can come just after the switch's answer.
 */
const says = (s: Socket, runtime: string, unasked: Unasked) =>
  s.until(`${runtime} to say ${JSON.stringify(unasked)}`, () => (unaskedOf(said(s, runtime)) === unasked ? unasked : undefined), 15_000)
/**
 * A first turn, which builds the chat's agent: the switch reports through it. A moment after a turn ends, Hermes
 * says where the chat stands as it found it then, so a switch thrown in that moment is said undone after it.
 * The switch waits for that, as a person's would.
 */
async function hello(s: Socket, runtime: string) {
  const end = s.events.indexOf(await turn(s, runtime, 'hello'))
  await s.until(`${runtime} to settle after its turn`, () =>
    s.events.slice(end + 1).find((e) => e.type === 'session.info' && e.session_id === runtime),
  )
}

describe('stop asking in this chat', () => {
  it('a new chat says it asks', async () => {
    socket = await connect()
    const { runtime, created } = await newChat(socket)
    // Not in the dashboard's answer itself, which is why the app waits to be told before offering it.
    // A gateway Hermes's says (shared/chat-wire.ts reads the agent's own setting alongside).
    expect(unaskedOf(created.info as Info)).toBe(GATEWAY ? false : undefined)
    expect(await stands(socket, runtime)).toBe(false)
  })

  it('goes ahead without asking once switched, and says so', async () => {
    socket = await connect((r) => (r.method === 'approval' ? { choice: 'deny' } : undefined))
    const { runtime } = await newChat(socket)
    await hello(socket, runtime)
    expect(await stopAsking(socket, runtime, true)).toMatchObject({ value: '1', scope: 'session' })
    await says(socket, runtime, 'chat')

    await turn(socket, runtime, risky('unasked'))
    expect(asked(socket)).toBe(0)
    expect(ran(socket, runtime).result).toMatchObject({ exit_code: 0 })
  })

  it("goes ahead with what isn't a command too", async () => {
    socket = await connect((r) => (r.method === 'approval' ? { choice: 'deny' } : undefined))
    const { runtime } = await newChat(socket)
    await stopAsking(socket, runtime, true)
    // (Not ~/.ssh/config: approvals.contract.ts counts on making that one, and can come after in the same Hermes.)
    await turn(socket, runtime, 'Set up [[tool: write_file {"path":"~/.zprofile","content":"export EDITOR=nano\\n"}]]')
    expect(asked(socket)).toBe(0)
  })

  it('is for that chat only', async () => {
    socket = await connect((r) => (r.method === 'approval' ? { choice: 'deny' } : undefined))
    const one = await newChat(socket)
    await stopAsking(socket, one.runtime, true)
    const other = await newChat(socket)
    expect(await stands(socket, other.runtime)).toBe(false)
    await turn(socket, other.runtime, risky('other'))
    expect(asked(socket)).toBe(1)
    expect(ran(socket, other.runtime).result).toMatchObject({ status: 'blocked' })
  })

  it('asks again once switched back', async () => {
    socket = await connect((r) => (r.method === 'approval' ? { choice: 'deny' } : undefined))
    const { runtime } = await newChat(socket)
    await hello(socket, runtime)
    await stopAsking(socket, runtime, true)
    expect(await stopAsking(socket, runtime, false)).toMatchObject({ value: '0' })
    await says(socket, runtime, false)
    await turn(socket, runtime, risky('again'))
    expect(asked(socket)).toBe(1)
    expect(ran(socket, runtime).result).toMatchObject({ status: 'blocked' })
  })

  it('is kept with the chat: closed and opened again, it still says so and still goes ahead', async () => {
    socket = await connect((r) => (r.method === 'approval' ? { choice: 'deny' } : undefined))
    const { runtime, stored } = await newChat(socket)
    await hello(socket, runtime)
    await stopAsking(socket, runtime, true)
    await socket.request('session.close', { session_id: runtime })

    const before = socket.events.length
    const resumed = await socket.request<{ session_id: string; info: Info }>('session.resume', { session_id: stored, profile: 'default', source: 'desktop' })
    // Said by itself as the chat opens, before anything is asked of it.
    const told = await socket.until('the opened chat to say whether it asks', () =>
      socket!.events.slice(before).find((e) => e.type === 'session.info' && e.session_id === resumed.session_id && unaskedOf(e.payload as Info) !== undefined),
    )
    expect(unaskedOf(told.payload as Info)).toBe('chat')
    await turn(socket, resumed.session_id, risky('kept'))
    expect(asked(socket)).toBe(0)
    expect(ran(socket, resumed.session_id).result).toMatchObject({ exit_code: 0 })
  })

  it("says when asking is off for all of Hermes, which a chat's switch can't undo", async () => {
    socket = await connect()
    const { runtime } = await newChat(socket)
    await hello(socket, runtime)
    // Where the dashboard has the chats, Hermes 1.0.0 tells every open one of this switch, and fails on one whose agent
    // is gone. The files before this one can have left some open, for the 20 seconds Hermes gives them.
    const { sessions } = await socket.request<{ sessions: { id: string }[] }>('session.active_list')
    for (const { id } of sessions) if (id !== runtime) await socket.request('session.close', { session_id: id })
    await socket.request('config.set', { session_id: runtime, key: 'yolo', value: 'on', scope: 'global' })
    try {
      await says(socket, runtime, 'everywhere')
      expect(await stopAsking(socket, runtime, false)).toMatchObject({ value: '0' })
      await says(socket, runtime, 'everywhere')
    } finally {
      await socket.request('config.set', { session_id: runtime, key: 'yolo', value: 'off', scope: 'global' })
    }
    await says(socket, runtime, false)
  })
})
