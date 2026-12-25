import { beforeAll, describe, expect, it } from 'vitest'
import { asked, resume, rpc, stored, wireOf } from './fake-hermes'

// A chat's own model and thinking. Where the dashboard keeps the chats, Hermes forgets the model
// once it lets the chat go, so this browser remembers the pick and puts it back. A gateway Hermes
// keeps both with the chat and says so on opening: there, one picked on another device stays.

const { getChat, openChat, setChatModel, useChats, wireChats } = await import('./chats')

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

let n = 0
/** A chat this browser picked a model for, opened again where Hermes says it runs `now`. */
async function reopened(now: { model: string; reasoning_effort: string }) {
  const id = `chat-${n++}`
  resume.mockResolvedValue({ session_id: `${id}-1`, running: false, info: { provider: 'fake', ...now } })
  await openChat(id, 'default')
  await setChatModel(id, 'murmur-fake-large', 'fake')
  stored.forEach((_, k) => k.includes('chat-pick') && k.endsWith(id) && stored.set(k, JSON.stringify({ model: 'murmur-fake-large', provider: 'fake', reasoning: 'high' })))
  rpc.mockClear()
  // Opened again on a new page.
  useChats.setState((s) => {
    const chats = { ...s.chats }
    delete chats[id]
    return { chats }
  })
  await openChat(id, 'default')
  await settle()
  return id
}

beforeAll(() => wireChats())

describe('a chat opened again after its model was picked here', () => {
  it('on a gateway Hermes, keeps the model and thinking Hermes has for it (picked on another device, say)', async () => {
    wireOf.mockResolvedValue({})
    const id = await reopened({ model: 'murmur-fake-small', reasoning_effort: 'low' })
    expect(asked('config.set')).toEqual([])
    expect(getChat(id)).toMatchObject({ model: 'murmur-fake-small', reasoning: 'low' })
  })

  it('where the dashboard keeps the chats, and forgot it, puts this browser’s pick back', async () => {
    await reopened({ model: 'murmur-fake-small', reasoning_effort: '' })
    expect(asked('config.set')[0]).toMatchObject({ key: 'model', value: 'murmur-fake-large --provider fake --session' })
  })
})
