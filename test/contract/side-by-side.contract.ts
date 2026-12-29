// One chat open in two places at once. On any Hermes, two devices with Murmur on them: a card answered on one
// isn't waited on any more, and the other finds out, and what's written on both at once shows once on each. And on a
// Hermes whose gateway keeps its chats, Murmur beside the Hermes Agent app's own chat (its dashboard's Chat tab):
// what's sent in one shows in the other, and a question answered in one goes away in the other.

import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { startGateway, stopGateway } from '@/hermes/gateway'
import { createChat, forgetChats, getChat, openChat, send, wireChats } from '@/state/chats'
import { olderThan } from '@shared/native-app.ts'
import { along } from '@shared/routines.ts'
import { yoursOf } from '@shared/wake.ts'
import { api, connect, fixed, GATEWAY, HERMES, newChat, q, turn, type Socket } from './client'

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

type Opened = { session_id: string; open_requests?: { id: string }[] }

describe('two devices on one chat', () => {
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

describe('messages from two devices waiting for the same reply to end', () => {
  type Taken = { status?: string; submission_id?: string; user_row_id?: number }
  type Row = { role: string; content: string; display_kind?: string | null; display_metadata?: { submission_id?: string; submission_ids?: string[]; _queued_prompt?: boolean } | null }
  /** They're answered as one, but on the first gateways each has a reply of its own. */
  const together = !GATEWAY || !olderThan(HERMES.version, '1.1.0')

  /** One chat on two devices, each of which can write in it. */
  async function shared() {
    const [laptop, phone] = [await socketFor(), await socketFor()]
    const { runtime, stored } = await newChat(laptop)
    const { session_id } = await phone.request<Opened>('session.resume', { session_id: stored, profile: 'default', source: 'desktop', omit_messages: true })
    const put = (method: string, more: object) => async (text: string) => [
      await laptop.request<Taken>(method, { session_id: runtime, text, profile: 'default', ...more }),
      (other: string) => phone.request<Taken>(method, { session_id, text: other, profile: 'default', ...more }),
    ] as const
    return {
      heard: (type: string) => laptop.of(runtime).filter((e) => e.type === type),
      until: laptop.until,
      ask: put('prompt.submit', { queued: true }),
      steer: put('session.steer', {}),
      yours: async () => (await api.get<{ messages: Row[] }>(`/api/sessions/${stored}/messages?${q('default')}`)).messages.filter((m) => m.role === 'user'),
      events: () => laptop.of(runtime),
    }
  }

  it('are said to wait, and then to be what the next reply answers', async () => {
    const chat = await shared()
    const [breakfast, lunch, dinner] = ['Breakfast? [[slow: 400]] [[say: Eggs and toast, and some coffee]]', 'And lunch?', 'And dinner?']
    const [first] = await chat.ask(breakfast)
    await chat.until('the first reply', () => chat.heard('message.start')[0])
    const [second, onPhone] = await chat.ask(lunch)
    const third = await onPhone(dinner)
    const saved = await chat.yours()
    await chat.until('all to be answered', () => chat.heard('message.complete')[together ? 1 : 2])

    expect((await chat.yours()).map((m) => m.content)).toEqual(together ? [breakfast, `${lunch}\n\n${dinner}`] : [breakfast, lunch, dinner])
    if (GATEWAY) {
      const names = [first, second, third].map((res) => res.submission_id!)
      expect([first, second, third]).toEqual(names.map(() => expect.objectContaining({ status: 'queued', submission_id: expect.any(String) })))
      expect((await chat.yours()).map(({ display_metadata: m }) => m?.submission_ids ?? [m?.submission_id])).toEqual(together ? [[names[0]], names.slice(1)] : names.map((name) => [name]))
      // As each reply starts: what it answers, and what waits for it to end.
      const queues = chat.events().flatMap((e, i, all) => {
        if (e.type !== 'message.start') return []
        const { pending } = all.slice(i).find((next) => next.type === 'session.info')!.payload as { pending: { input_id: string; status: string }[] }
        return [pending.filter((m) => m.status !== 'finished').map((m) => `${names.indexOf(m.input_id) + 1} ${m.status}`)]
      })
      expect(queues).toEqual(together ? [['1 started'], ['2 started', '3 started']] : [['1 started'], ['2 started', '3 queued'], ['3 started']])
    } else {
      expect([first, second, third]).toEqual([{ status: 'streaming', user_row_id: expect.any(Number) }, { status: 'queued' }, { status: 'queued' }])
      // What waits is saved as one message, which grows, marked as waiting. As it's answered, it's saved anew.
      expect(saved.map((m) => [m.content, !!m.display_metadata?._queued_prompt])).toEqual([[breakfast, false], [`${lunch}\n\n${dinner}`, true]])
      const asks = chat.heard('message.start').map((e) => (e.payload as { user_text?: string } | undefined)?.user_text)
      expect(asks).toEqual(olderThan(HERMES.version, '1.1.0') ? [undefined, undefined] : [breakfast, `${lunch}\n\n${dinner}`])
    }
  })

  it('are a line each of one message, when they’re for the reply under way', async () => {
    const chat = await shared()
    await chat.ask('Tidy up [[tool: terminal {"command":"sleep 3"}]]')
    await chat.until('its step', () => chat.heard('tool.start')[0])
    const [, onPhone] = await chat.steer('The kitchen first')
    await onPhone('And the hall')
    await chat.until('the reply', () => chat.heard('message.complete')[0])
    expect((await chat.yours()).filter((m) => m.display_kind === 'steer').map(yoursOf)).toEqual(['The kitchen first\nAnd the hall'])
  })
})

describe('what two devices write in one chat, in Murmur', () => {
  beforeAll(() => {
    startGateway()
    wireChats()
  })
  afterAll(() => stopGateway())

  /** A chat as Murmur shows it: each message, reply and step. */
  const shown = (id: string) =>
    getChat(id)!.items.flatMap((i) =>
      i.kind === 'user' ? (i.parts ?? [i]).map((p) => p.text + (i.waits ? ' (waits)' : '')) : i.kind === 'assistant' ? [i.text] : i.kind === 'tool' ? [`(${i.name})`] : [i.kind])

  /** A chat open in Murmur, and on another device that writes in it. */
  async function shared() {
    const id = await createChat('default')
    await send(id, 'Hello')
    await expect.poll(() => shown(id)).toEqual(['Hello', 'pong'])
    const phone = await socketFor()
    const { session_id } = await phone.request<Opened>('session.resume', { session_id: id, profile: 'default', source: 'desktop', omit_messages: true })
    return { id, write: (text: string) => phone.request('prompt.submit', { session_id, text, profile: 'default', queued: true }) }
  }

  async function reopened(id: string) {
    forgetChats(() => true)
    await openChat(id, 'default')
    return shown(id)
  }

  it('is all there while it waits and once it’s answered, whatever the agent was told with the first', async () => {
    const { id, write } = await shared()
    const first = 'Breakfast? [[slow: 400]] [[say: Eggs and toast, and some coffee]]'
    await send(id, first)
    const [lunch, dinner] = ['And lunch? [[say: Soup]]', 'And dinner? [[say: Fish]]']
    await write(`${lunch}\n\n${along({ found: [{ routine: 'Market watch', when: 'today at 9:15 AM', text: 'Fresh fish is in.' }], note: true })}`)
    await write(dinner)
    // (Only a gateway says how many it is. On the first ones, each has its own reply.)
    const waiting = GATEWAY ? [lunch, dinner] : [`${lunch}\n\n${dinner}`]
    expect((await reopened(id)).slice(-waiting.length)).toEqual(waiting.map((message) => `${message} (waits)`))
    const answered = GATEWAY && olderThan(HERMES.version, '1.1.0') ? [lunch, 'Soup', dinner, 'Fish'] : [...waiting, 'Soup']
    const all = ['Hello', 'pong', first, 'Eggs and toast, and some coffee', ...answered]
    await expect.poll(() => shown(id), { timeout: 30_000 }).toEqual(all)
    expect(await reopened(id)).toEqual(all)
  })

  it('shows once when it’s written at the same moment, with the steps of each reply under what they’re for', async () => {
    const { id, write } = await shared()
    for (const meal of ['lunch', 'dinner', 'supper']) {
      const [mine, theirs] = ['cook', 'clean'].map((what) => `Who will ${what} for ${meal}? [[tool: terminal {"command":"sleep 0.3; echo ${what}"}]]`)
      await Promise.all([send(id, mine), write(theirs)])
      const last = () => shown(id).slice(shown(id).findIndex((line) => line === mine || line === theirs))
      // (Asked as one, they have one reply.)
      const own = [mine, theirs].map((line) => [line, '(terminal)', '[[tool done]]'])
      const one = ['(terminal)', '[[tool done]]']
      await expect.poll(last, { timeout: 30_000 }).toBeOneOf([own.flat(), own.toReversed().flat(), [mine, theirs, ...one], [theirs, mine, ...one]])
      await expect.poll(() => getChat(id)!.status).toBe('idle')
      const live = shown(id)
      expect(await reopened(id)).toEqual(live)
    }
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
