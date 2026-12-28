// What an agent made (server/made.ts, the "Made by" shelf on its page) is read
// out of Hermes's own chats, since Hermes keeps no list of it: a reply that
// hands a file over names it on a MEDIA: line, which the chat's transcript
// gives back as said, after the message that asked for it. A deleted chat
// leaves Hermes's list, and a file that isn't on the host answers 404, so
// neither is on the shelf.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startGateway, stopGateway } from '@/hermes/gateway'
import type { Made } from '@shared/made.ts'
import { connect, newChat, sleep, turn, type Socket } from './client'

let socket: Socket
// No number in its name: `vault` has this agent pay with a card, and from then on Hermes's own image blanks the card's month,
// "12", out of all it says, a file's path too (`card-values` in docs/hermes/workarounds.md).
const dir = '/opt/data/contract-made'

beforeAll(async () => {
  startGateway()
  socket = await connect((r) => (r.method === 'approval' ? { choice: 'once' } : undefined))
})
afterAll(() => {
  socket?.close()
  stopGateway()
})

/** What the agent's page is given, asked until the server's done looking and `done` holds. */
async function shelf(done: (made: Made[]) => boolean) {
  let last: unknown
  for (const deadline = Date.now() + 30_000; Date.now() < deadline; await sleep(500)) {
    const res = await fetch('/murmur/made?agent=default')
    expect(res.status).toBe(200)
    last = await res.json()
    const { made, reading } = last as { made: Made[]; reading: boolean }
    if (!reading && done(made)) return made
  }
  throw new Error(`Never there: ${JSON.stringify(last)}`)
}

/** A chat whose agent writes `files` (that are on the host) and hands over `handed`, asked for in `words`. */
async function handOver(words: string, files: string[], handed: string[]) {
  const { runtime, stored } = await newChat(socket)
  const write = files.map((f) => `echo made > ${f}`).join(' && ')
  await turn(socket, runtime, `Make them [[tool: terminal {"command":"mkdir -p ${dir} && ${write}"}]]`)
  await turn(socket, runtime, `${words} [[say: Here you go.\n${handed.map((f) => `MEDIA:${f}`).join('\n')}]]`)
  return { runtime, stored }
}

describe('what an agent made', () => {
  it('is what its replies handed over, with the words that asked for it', async () => {
    const budget = `${dir}/trip-budget.csv`
    const { stored } = await handOver('Split the trip costs into a spreadsheet', [budget], [budget])
    const made = await shelf((m) => m.some((t) => t.chat === stored))
    expect(made.filter((t) => t.chat === stored)).toEqual([
      expect.objectContaining({
        path: budget,
        chat: stored,
        asked: expect.stringMatching(/^Split the trip costs into a spreadsheet/),
      }),
    ])
    const at = made.find((t) => t.chat === stored)!.at
    expect(Math.abs(at - Date.now())).toBeLessThan(5 * 60_000)
  })

  it('leaves out a file that isn’t on the host', async () => {
    const kept = `${dir}/kept.md`
    const { stored } = await handOver('Write it down', [kept], [kept, `${dir}/never-written.md`])
    const made = await shelf((m) => m.some((t) => t.chat === stored))
    expect(made.filter((t) => t.chat === stored).map((t) => t.path)).toEqual([kept])
  })

  it('goes with a chat that’s deleted', async () => {
    const page = `${dir}/tides.html`
    const { runtime, stored } = await handOver('Make a page with the tides', [page], [page])
    await shelf((m) => m.some((t) => t.chat === stored))
    // As deleteChat does it.
    await socket.request('session.close', { session_id: runtime })
    await socket.request('session.delete', { session_id: stored, profile: 'default' })
    await shelf((m) => !m.some((t) => t.chat === stored))
  })
})
