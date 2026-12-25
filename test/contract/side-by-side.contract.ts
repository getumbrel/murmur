// Murmur beside the Hermes Agent app's own chat (its dashboard's Chat tab), on
// a Hermes whose gateway keeps its chats: both attached to one chat at once.
// What's sent in one shows in the other, and a question answered in one goes
// away in the other. (Where the dashboard keeps the chats, each of its tabs has
// its own copy of a live chat, and isn't told that another answered.)

import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { connect, GATEWAY, newChat, turn, type Socket } from './client'

const risky = 'Tidy up [[tool: terminal {"command":"rm -rf /opt/data/contract-side-by-side"}]]'

let open: Socket[] = []
afterEach(() => {
  for (const socket of open) socket.close()
  open = []
})
const socketFor = async () => {
  const socket = await connect()
  open.push(socket)
  return socket
}

describe.runIf(GATEWAY)('beside the Hermes Agent app’s own chat', () => {
  /** The Hermes Agent app opening a chat, in the gateway's own words. */
  const attach = (app: Socket, stored: string) => app.raw('session.resume', { session_id: stored, omit_messages: true })

  it('shows Murmur what was sent from there, as it streams', async () => {
    const murmur = await socketFor()
    const { runtime, stored } = await newChat(murmur)
    await turn(murmur, runtime, 'First [[say: One]]')
    const app = await socketFor()
    await attach(app, stored)
    const from = murmur.events.length
    await app.raw('prompt.submit', { session_id: stored, text: 'From the Hermes app [[slow: 50]] [[say: Seen here too]]', submission_id: randomUUID() })
    const done = await murmur.until('the reply', () =>
      murmur.events.slice(from).find((e) => e.type === 'message.complete' && e.session_id === runtime),
    )
    expect((done.payload as { text?: string }).text).toBe('Seen here too')
    expect(murmur.events.slice(from).some((e) => e.type === 'message.delta' && e.session_id === runtime)).toBe(true)
  })

  it('takes away Murmur’s card when the question is answered there', async () => {
    const murmur = await socketFor()
    const { runtime, stored } = await newChat(murmur)
    const app = await socketFor()
    await attach(app, stored)
    const from = murmur.events.length
    await murmur.request('prompt.submit', { session_id: runtime, text: risky, profile: 'default' })
    const card = await murmur.serverRequest('approval')
    const there = await app.serverRequest('approval')
    expect(there.id).toBe(card.id)
    there.respond({ choice: 'once' })
    // Murmur's card goes as answered elsewhere, not as given up on (src/state/chats.ts request.cancel).
    const gone = await murmur.until('the card to go', () =>
      murmur.events.slice(from).find((e) => e.type === 'request.cancel' && (e.payload as { id?: string }).id === card.id),
    )
    expect(gone.payload).toMatchObject({ reason: 'settled' })
    const ran = await murmur.until('the step', () => murmur.events.slice(from).find((e) => e.type === 'tool.complete' && e.session_id === runtime))
    expect((ran.payload as { result: Record<string, unknown> }).result).toMatchObject({ exit_code: 0 })
  })

  it('takes away the Hermes Agent app’s question when it’s answered in Murmur', async () => {
    const murmur = await socketFor()
    const { runtime, stored } = await newChat(murmur)
    const app = await socketFor()
    await attach(app, stored)
    const from = app.events.length
    await murmur.request('prompt.submit', { session_id: runtime, text: risky, profile: 'default' })
    const there = await app.serverRequest('approval')
    ;(await murmur.serverRequest('approval')).respond({ choice: 'deny' })
    await app.until('its question to go', () =>
      app.events.slice(from).find((e) => e.type === 'request.cancel' && (e.payload as { id?: string }).id === there.id),
    )
  })
})
