import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { emit, requests, resume, rpc } from './fake-hermes'
import type { ServerRequest } from '@/hermes/gateway'
import type { ChatItem } from '@/features/chat/types'

// A question the agent asks you: when it stops waiting for the answer, and when you write a message instead.

const { getChat, openChat, send, wireChats } = await import('./chats')

const question = (id: string) =>
  requests.some((fn) =>
    fn({
      id,
      method: 'clarify',
      params: { session_id: 'rt', questions: [{ qid: 'q0', question: 'Which colour?', choices: ['Oat', 'Slate'] }] },
      respond: vi.fn(),
      fail: vi.fn(),
    } as unknown as ServerRequest),
  )
/** What was sent for a message: an interrupt, a steer, or the message itself. */
const sent = () =>
  rpc.mock.calls.flatMap(([method, params]) =>
    method === 'prompt.submit' ? [`${method} ${params?.text}`] : /^session\.(interrupt|steer)$/.test(method) ? [method] : [],
  )
const shown = (items: ChatItem[]) =>
  items.flatMap((i) =>
    i.kind === 'clarify'
      ? [`clarify ${i.status}`]
      : i.kind === 'user'
        ? [`you: ${i.text}`]
        : i.kind === 'notice'
          ? [i.text]
          : [],
  )

let n = 0
async function asked() {
  const id = `q${++n}`
  await openChat(id, 'default')
  question(`srq-${n}`)
  return { id, request: `srq-${n}` }
}

beforeAll(() => wireChats())
beforeEach(() => void resume.mockResolvedValue({ session_id: 'rt', running: true }))

describe('a question the agent stops waiting on', () => {
  it('stays in the chat, saying it went unanswered', async () => {
    const { id, request } = await asked()
    expect(shown(getChat(id)!.items)).toEqual(['clarify pending'])
    emit('request.cancel', { id: request, method: 'clarify', reason: 'timeout' })
    const item = getChat(id)!.items.find((i) => i.kind === 'clarify')
    expect(item).toMatchObject({ status: 'missed', questions: [{ question: 'Which colour?' }] })
  })

  it('goes when it was withdrawn some other way (the reply stopped)', async () => {
    const { id, request } = await asked()
    emit('request.cancel', { id: request, method: 'clarify', reason: 'interrupted' })
    expect(shown(getChat(id)!.items)).toEqual([])
  })
})

describe('a message written instead of answering', () => {
  it('ends the wait and goes in as a message, rather than waiting behind the question', async () => {
    const { id } = await asked()
    const sending = send(id, 'Slate, please')
    // Not steered into the reply: Hermes would hold that until the question's wait ran out.
    await vi.waitFor(() => expect(sent()).toEqual(['session.interrupt']))
    // The reply stops; the message goes once it has.
    emit('message.complete', { status: 'interrupted', text: '' })
    await sending
    expect(sent()).toEqual(['session.interrupt', 'prompt.submit Slate, please'])
    // The question shows as answered, with the message under it, and no "Stopped": you didn't stop it.
    expect(shown(getChat(id)!.items)).toEqual(['clarify answered', 'you: Slate, please'])
  })

  it('still steers a reply that isn’t waiting on a question', async () => {
    const id = 'steered'
    await openChat(id, 'default')
    emit('message.start')
    emit('message.delta', { text: 'Looking at oat' })
    await send(id, 'And make it quick')
    expect(sent()).toEqual(['session.steer'])
  })
})
