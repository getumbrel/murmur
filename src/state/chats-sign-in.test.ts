import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { answer, get, resume, rpc, submits, until } from './fake-hermes'

// A message still waiting for the connection when you go to sign in again (carry.ts), in the page you come back to.

type Carrier = { take: () => unknown[]; bring: (things: unknown[]) => void }
let messages: Carrier
let carried: string[] = []
vi.mock('./carry', () => ({
  carries: (name: string, carrier: Carrier) => void (name === 'messages' && (messages = carrier)),
  isCarried: (id: string) => carried.includes(id),
  notCarried: () => {},
}))

type Saved = { id: number; role: string; timestamp: number; content: string }
const LISBON: Saved = { id: 1, role: 'user', timestamp: 1, content: 'Plan a trip to Lisbon' }
const HOTEL: Saved = { id: 2, role: 'user', timestamp: 2, content: 'Then find a hotel' }

let n = 0
/** Written just before signing in, and the page that's opened after it. */
async function throughSignIn(saved: Saved[]) {
  const id = `signed-${n++}`
  get.mockResolvedValue({ messages: [LISBON] })
  rpc.mockImplementation((method) => (method === 'prompt.submit' ? new Promise(() => {}) : Promise.resolve(answer(method))))
  vi.resetModules()
  const before = await import('./chats')
  await before.openChat(id, 'default')
  void before.send(id, 'Then find a hotel')
  await until(() => expect(submits()).toHaveLength(1))
  const things = messages.take()
  carried = (things as { id: string }[]).map((m) => m.id)

  rpc.mockReset()
  rpc.mockImplementation(async (method) => (method === 'prompt.submit' ? { status: 'streaming', user_row_id: 2 } : answer(method)))
  get.mockResolvedValue({ messages: saved })
  vi.resetModules()
  const after = await import('./chats')
  await after.openChat(id, 'default')
  return { id, things, after }
}

beforeAll(() => {
  vi.useFakeTimers()
  vi.stubGlobal('location', { pathname: '/' })
})
afterAll(() => void vi.useRealTimers())
beforeEach(() => {
  resume.mockResolvedValue({ session_id: 'rt', running: false })
})

it('goes by itself, and its words don’t come back to the box meanwhile', async () => {
  const { id, things, after } = await throughSignIn([LISBON])
  expect(after.heldBack(id)).toEqual([])
  messages.bring(things)
  await until(() => expect(submits()).toEqual([expect.objectContaining({ text: 'Then find a hotel' })]))
  expect(after.getChat(id)!.items.filter((i) => i.kind === 'user')).toHaveLength(2)
})

it('isn’t sent again when Hermes had it after all', async () => {
  const { id, things, after } = await throughSignIn([LISBON, HOTEL])
  messages.bring(things)
  const { held } = await import('./outbox')
  await until(() => expect(held(id)).toEqual([]))
  expect(after.getChat(id)!.items.filter((i) => i.kind === 'user')).toHaveLength(2)
  expect(submits()).toEqual([])
})
