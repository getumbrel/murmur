import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/hermes/rest', () => ({ api: { get: vi.fn() }, within: (ms: number) => ({ ms }) }))
vi.mock('@/hermes/kept', () => ({ everyHermes: () => [null] }))

const { askRead, heardReads, isUnread, markChatSeen, useSeen } = await import('./seen')
const { api } = (await import('@/hermes/rest')) as unknown as { api: { get: ReturnType<typeof vi.fn> } }

const HOUR = 3_600_000
/** Whether this chat, last moved at `at`, shows as new here. */
const looksNew = (id: string, at: number) => isUnread(useSeen.getState(), id, at)

beforeEach(() => {
  // Murmur first ran here a day ago; nothing's been looked at since.
  useSeen.setState({ seen: {}, since: { '': Date.now() - 24 * HOUR }, viewing: undefined })
  api.get.mockReset()
})

describe('a chat read on another device', () => {
  it('reads as read here once Hermes says how far it was read', () => {
    const reply = Date.now() - HOUR
    expect(looksNew('lisbon', reply)).toBe(true)
    // Read on the phone ten minutes after the reply came in.
    heardReads([{ id: 'lisbon', last_read_at: (reply + 10 * 60_000) / 1000 }])
    expect(looksNew('lisbon', reply)).toBe(false)
    // Something new after that is new everywhere.
    expect(looksNew('lisbon', reply + 20 * 60_000)).toBe(true)
  })

  it('takes nothing from a chat nobody has read, or one marked unread', () => {
    const reply = Date.now() - HOUR
    heardReads([
      { id: 'never', last_read_at: null },
      { id: 'marked', last_read_at: 0 },
      { id: 'old', last_read_at: undefined },
    ])
    expect(looksNew('never', reply)).toBe(true)
    expect(looksNew('marked', reply)).toBe(true)
    expect(looksNew('old', reply)).toBe(true)
  })

  it('never moves a mark back', () => {
    markChatSeen('lisbon')
    const here = useSeen.getState().seen.lisbon
    heardReads([{ id: 'lisbon', last_read_at: (here - HOUR) / 1000 }])
    expect(useSeen.getState().seen.lisbon).toBe(here)
    // And a look here doesn't undo a later one Hermes heard of (its clock may run ahead).
    heardReads([{ id: 'lisbon', last_read_at: (here + HOUR) / 1000 }])
    markChatSeen('lisbon')
    expect(useSeen.getState().seen.lisbon).toBe(here + HOUR)
  })
})

describe('asking Hermes', () => {
  it('asks only about chats that look new here, once each', async () => {
    const reply = Date.now() - HOUR
    markChatSeen('read-here')
    api.get.mockResolvedValue({ id: 'x', last_read_at: (reply + 1000) / 1000 })
    await askRead([
      { id: 'read-here', at: reply, agent: 'default' },
      { id: 'lisbon', at: reply, agent: 'default' },
      { id: 'lisbon', at: reply, agent: 'default' },
      // Moved before Murmur first ran here, so it was never new.
      { id: 'ancient', at: reply - 48 * HOUR, agent: 'default' },
    ])
    expect(api.get).toHaveBeenCalledTimes(1)
    expect(api.get).toHaveBeenCalledWith('/api/sessions/lisbon?profile=default', { ms: 3_000 })
    expect(looksNew('lisbon', reply)).toBe(false)
  })

  it('leaves a chat as it looks when Hermes can’t say', async () => {
    const reply = Date.now() - HOUR
    api.get.mockRejectedValue(new Error('gone'))
    await expect(askRead([{ id: 'lisbon', at: reply, agent: 'default' }])).resolves.toBeUndefined()
    expect(looksNew('lisbon', reply)).toBe(true)
  })

  it('stops asking a Hermes too old to keep how far a chat was read', async () => {
    const reply = Date.now() - HOUR
    api.get.mockResolvedValue({ id: 'lisbon', title: 'Lisbon in May' })
    await askRead([{ id: 'lisbon', at: reply, agent: 'old~atlas' }])
    await askRead([{ id: 'porto', at: reply, agent: 'old~atlas' }])
    expect(api.get).toHaveBeenCalledTimes(1)
    expect(looksNew('lisbon', reply)).toBe(true)
  })
})
