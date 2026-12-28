// One chat open in two places at once. On any Hermes, two devices with Murmur on them: a card answered on one
// isn't waited on any more, and the other finds out. And on a Hermes whose gateway keeps its chats, Murmur beside
// the Hermes Agent app's own chat (its dashboard's Chat tab): what's sent in one shows in the other, and a question
// answered in one goes away in the other.

import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { connect, fixed, GATEWAY, newChat, turn, type Socket } from './client'

const risky = 'Tidy up [[tool: terminal {"command":"rm -rf /opt/data/contract-side-by-side"}]]'
const question = 'Ask me [[tool: clarify {"questions":[{"question":"Which colour?","choices":["Oat","Slate"]}]}]]'

let open: Socket[] = []
afterEach(() => {
  for (const socket of open) socket.close()
  open = []
})
const socketFor = async (...answer: Parameters<typeof connect>) => {
  const socket = await connect(...answer)
  open.push(socket)
  return socket
}

describe('two devices on one chat', () => {
  type Opened = { session_id: string; open_requests?: { id: string }[] }

  it.each([
    ['approval', risky, { choice: 'once' }],
    ['clarify', question, { answers: { q0: 'Slate' } }],
  ])('a card answered on one isn’t waited on any more, and the other finds out: %s', async (kind, text, answer) => {
    // (Neither turns a card down: it waits, as on a screen nobody has tapped.)
    const [laptop, phone] = [await socketFor(() => true), await socketFor(() => true)]
    const { runtime, stored } = await newChat(laptop)
    /** Getting on the chat, as a phone does each time it wakes (src/state/chats.ts resume), and what that says is waiting. */
    const wake = () => phone.request<Opened>('session.resume', { session_id: stored, profile: 'default', source: 'desktop', omit_messages: true, lazy: true })
    const { session_id } = await wake()
    const onWaking = async () => ((await wake()).open_requests ?? []).map((r) => r.id)
    /** What it's told when it asks, awake (checkCards). */
    const onAsking = async () =>
      (await phone.request<Opened>('session.events.since', { session_id, last_seen: Number.MAX_SAFE_INTEGER })).open_requests!.map((r) => r.id)

    await laptop.request('prompt.submit', { session_id: runtime, text, profile: 'default' })
    const card = await laptop.serverRequest(kind)
    expect((await phone.serverRequest(kind)).id).toBe(card.id)
    expect([await onWaking(), await onAsking()]).toEqual([[card.id], [card.id]])

    const from = phone.events.length
    card.respond(answer)
    await phone.until('the step', () => phone.events.slice(from).find((e) => e.type === 'tool.complete' && e.session_id === session_id))
    expect([await onWaking(), await onAsking()]).toEqual([[], []])
    // A gateway tells it at once, so there it doesn't ask. The dashboard says nothing.
    const told = phone.events.slice(from).filter((e) => e.type === 'request.cancel').map((e) => (e.payload as { id?: string; reason?: string }).reason)
    if (GATEWAY) expect(told).toEqual([expect.stringMatching(/^(settled|resolved)$/)])
    else expect(told, fixed('A card answered on another device')).toEqual([])
  })
})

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
