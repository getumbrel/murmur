import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentsKey, useFreshAgents, type Agent } from '@/state/agents'
import { useChats, type Chat } from '@/state/chats'
import { settledAt } from '@/state/status'
import { recentAgents, withReply } from './newest'
import { directChats, mergeFeed } from './feed'

vi.mock('@/lib/transitions', () => ({}))

const agent = { id: 'basil', name: 'Basil', hue: 30, role: '', isDefault: false }
const chat = {
  id: 'lunch', profile: 'basil', title: 'Leek soup',
  items: [{ kind: 'assistant' as const, id: 'a', text: 'Ready.', at: 1000, streaming: false }],
}

// Run the roster's effect with a real query client and chat store.
let client: QueryClient
let stop: (() => void) | void
vi.mock(import('@tanstack/react-query'), async (original) => ({ ...await original(), useQueryClient: () => client }))
vi.mock(import('react'), async (original) => ({ ...await original(), useEffect: (start) => { stop = start() } }))

describe('an agent’s newest chat, for its row', () => {
  const read = 1_800_000_000_000
  const known = { id: 'pantry', title: 'Dinner from the pantry', at: read - 3_600_000 }
  const opening = { kind: 'user' as const, id: 'u', text: 'What can I make with leeks?', at: read + 2000 }
  const reply = { ...chat.items[0], at: read + 9000 }
  const latest = () => client.getQueryData<Agent[]>(agentsKey)![0].lastChat
  const show = (change: Partial<Chat>) => {
    const next: Chat = { ...chat, ready: true, status: 'idle', ...change }
    useChats.setState({ chats: { [next.id]: next } })
  }
  const finish = (change: Partial<Chat> = {}) => {
    show({ ...change, status: 'working' })
    show(change)
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(reply.at)
    vi.stubGlobal('document', { visibilityState: 'hidden', addEventListener: vi.fn() })
    client = new QueryClient()
    client.setQueryData(agentsKey, [{ ...agent, lastChat: known }])
    useFreshAgents()
  })

  afterEach(() => {
    stop?.()
    client.clear()
    useChats.setState({ chats: {} })
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('is the roster’s, when this device has seen nothing since', () => {
    expect(latest()).toBe(known)
    show({ ready: false, items: [] })
    show({ items: [{ ...reply, at: read - 7_100_000 }] })
    expect(latest()).toBe(known)
  })

  it('is the chat a reply has just landed in here, before the roster catches up', () => {
    finish({ title: undefined, items: [opening, reply] })
    expect(latest()).toEqual({ id: chat.id, title: opening.text, at: reply.at })
    finish({ id: 'soup', title: 'Cooking with leeks', items: [opening, reply] })
    expect(latest()?.title).toBe('Cooking with leeks')
  })

  it('gives way to the roster once that has been read again', async () => {
    let land!: (list: Agent[]) => void
    const earlier = client.fetchQuery({ queryKey: agentsKey, queryFn: () => new Promise<Agent[]>((r) => { land = r }) }).catch(() => {})
    finish({ title: undefined, items: [opening, reply] })
    land([{ ...agent, lastChat: known }])
    await earlier
    expect(latest()?.title).toBe(opening.text)
    const named = { id: chat.id, title: 'Cooking with leeks', at: read + 9500 }
    await client.fetchQuery({ queryKey: agentsKey, queryFn: async () => [{ ...agent, lastChat: named }] })
    expect(latest()).toEqual(named)
  })

  it('keeps the roster’s name for the same chat, moved on', () => {
    client.setQueryData(agentsKey, [{ ...agent, lastChat: { ...known, main: true } }])
    finish({ id: known.id, title: 'Bot Chat', items: [reply] })
    expect(latest()).toEqual({ ...known, main: true, at: reply.at })
  })

  it('moves a main chat to the top of Today on completion before a roster read', () => {
    client.setQueryData(agentsKey, [{ ...agent, lastChat: known, mainChatId: chat.id, mainChatAt: read - 86_400_000 }])
    const list = () => {
      const page = { sessions: [{ id: known.id, profile: agent.id, last_active: known.at / 1000, message_count: 2 }] }
      const rows = directChats([{ server: null, offset: 0, page }], client.getQueryData<Agent[]>(agentsKey)!)
      return mergeFeed(rows, [], 0, new Set(), {})
    }
    show({ items: [reply] })
    expect(list().map(c => c.id)).toEqual([known.id, chat.id])
    finish({ title: 'Bot Chat', items: [opening, reply] })
    expect(list().map(c => c.id)).toEqual([chat.id, known.id])
    expect(list()[0]).toMatchObject({ main: true, title: 'Main chat', at: reply.at, latest: true })
  })

  it('doesn’t count a reply still being written, a message not sent yet, or another agent’s chat', () => {
    finish({ items: [{ ...opening, pending: true }, { ...reply, streaming: true }] })
    finish({ profile: 'wren', items: [opening, reply] })
    expect(latest()).toBe(known)
  })

  it('isn’t fooled by a Hermes whose clock runs ahead of this device’s', () => {
    const ahead = { ...known, at: read + 290_000 }
    client.setQueryData(agentsKey, [{ ...agent, lastChat: ahead }])
    show({ items: [{ ...reply, at: read + 110_000 }] })
    expect(latest()).toEqual(ahead)
  })

  it('is the device’s for an agent the roster has no chat for yet', () => {
    client.setQueryData(agentsKey, [agent])
    finish({ title: undefined, items: [opening, reply] })
    expect(latest()).toEqual({ id: chat.id, title: opening.text, at: reply.at })
  })
})

it.each([301000, -301000])('a turn completing after a roster read wins regardless of server time %s', (at) => {
  const before = { ...agent, lastChat: { id: 'other', at, title: 'Breakfast' } }
  const other = { ...agent, id: 'wren' }
  const updated = withReply([before, other], chat, 5000)
  expect(updated[0].lastChat).toEqual({ id: 'lunch', title: 'Leek soup', at: 5000 })
  expect(updated[1]).toBe(other)
})

it.each(['[SILENT]', '---', ' '])('does not promote an empty reply (%s)', (text) => {
  const before = [agent]
  expect(withReply(before, { ...chat, items: [{ ...chat.items[0], text }] })).toBe(before)
})

it('keeps the main chat’s name', () => {
  const before = { ...agent, lastChat: { id: chat.id, at: 100, title: 'Main chat', main: true } }
  expect(withReply([before], chat, 5000)[0].lastChat).toEqual({ ...before.lastChat, at: 5000 })
})

it('orders Buddies by activity, with no special place for the main agent', () => {
  const main = { ...agent, id: 'default', isDefault: true, lastChat: { id: 'a', title: 'A', at: 1 } }
  const newer = { ...agent, lastChat: { id: 'b', title: 'B', at: 3 } }
  const middle = { ...main, id: 'wren', isDefault: false, lastChat: { id: 'c', title: 'C', at: 2 } }
  expect(recentAgents([main, newer, middle], [])).toEqual([newer, middle, main])
  settledAt('agent:default', 1, undefined)
  const working = { ...main, lastChat: { ...main.lastChat, at: 4 } }
  expect(recentAgents([working, newer, middle], ['default'])).toEqual([newer, middle, working])
  expect(recentAgents([working, newer, middle], [])).toEqual([working, newer, middle])
})
