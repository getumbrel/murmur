import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/hermes/rest', () => ({ api: { get: vi.fn() }, within: (ms: number) => ({ ms }) }))
vi.mock('@/hermes/kept', () => ({ everyHermes: () => [null], keptOn: () => undefined, keepOn: vi.fn() }))

const { askRead, heardReads, isUnread, markChatSeen, sharedLook, useSeen } = await import('./seen')
const { api } = (await import('@/hermes/rest')) as unknown as { api: { get: ReturnType<typeof vi.fn> } }

const HOUR = 3_600_000
/** Whether this chat, last moved at `at`, shows as new here. */
const looksNew = (id: string, at: number) => isUnread(useSeen.getState(), id, at)

beforeEach(() => {
  // Murmur first ran here a day ago; nothing's been looked at since.
  useSeen.setState({ seen: {}, shared: {}, since: { '': Date.now() - 24 * HOUR }, viewing: undefined })
  api.get.mockReset()
})

describe('a chat read on another device', () => {
  it.each([-60_000, 60_000])('notices the next reply after a look here with a clock offset of %i ms', (skew) => {
    markChatSeen('river')
    const there = useSeen.getState().seen.river + skew
    heardReads([{ id: 'river', last_read_at: there / 1000 }])
    expect(looksNew('river', there)).toBe(false)
    expect(looksNew('river', there + 20_000)).toBe(true)
    // An older list arriving late can't undo the acknowledgement.
    heardReads([{ id: 'river', last_read_at: (there - HOUR) / 1000 }])
    expect(looksNew('river', there)).toBe(false)
  })

  it('counts another look locally until Hermes moves its mark too', () => {
    const there = Date.now() - 60_000
    const row = { id: 'river', last_read_at: there / 1000 }
    heardReads([row])
    expect(looksNew('river', there + 10_000)).toBe(true)
    markChatSeen('river')
    heardReads([row])
    expect(looksNew('river', there + 10_000)).toBe(false)
    heardReads([{ id: 'river', last_read_at: (there + 15_000) / 1000 }])
    expect(looksNew('river', there + 20_000)).toBe(true)
  })

  it('uses the shared mark again when reopening the same messages and after a reload', () => {
    let saved = '{}'
    vi.stubGlobal('localStorage', { getItem: () => saved, setItem: (_key: string, value: string) => (saved = value) })
    try {
      const there = Date.now() - 60_000
      markChatSeen('river')
      heardReads([{ id: 'river', last_read_at: there / 1000 }])
      expect(JSON.parse(saved).river).toBe(there)
      markChatSeen('river')
      sharedLook('river', true)
      expect(JSON.parse(saved).river).toBe(there)
      expect(looksNew('river', there + 20_000)).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })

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

describe('a chat that isn’t its agent’s newest', () => {
  const again = (id: string, at: number) => isUnread(useSeen.getState(), id, at, undefined, true)

  beforeEach(() => useSeen.setState({ every: { '': Date.now() - 12 * HOUR } }))

  it('is new when it moved after you’d been in it, here or on another device', () => {
    useSeen.setState({ seen: { here: Date.now() - 6 * HOUR } })
    heardReads([{ id: 'elsewhere', last_read_at: (Date.now() - 6 * HOUR) / 1000 }])
    for (const id of ['here', 'elsewhere']) {
      expect(again(id, Date.now() - 7 * HOUR)).toBe(false)
      expect(again(id, Date.now() - HOUR)).toBe(true)
    }
    markChatSeen('here')
    expect(again('here', Date.now() - HOUR)).toBe(false)
  })

  it('isn’t if you’ve never opened it', () => {
    expect(looksNew('never', Date.now() - HOUR)).toBe(true)
    expect(again('never', Date.now() - HOUR)).toBe(false)
  })

  it('stays quiet about what came in before Murmur kept track of them all', () => {
    useSeen.setState({ seen: { old: Date.now() - 20 * HOUR } })
    expect(again('old', Date.now() - 13 * HOUR)).toBe(false)
    expect(again('old', Date.now() - 11 * HOUR)).toBe(true)
  })
})

describe('asking Hermes', () => {
  it('checks a first shared look even when the phone clock hides the next reply', async () => {
    markChatSeen('river')
    sharedLook('river')
    const there = Date.now() - 60_000
    api.get.mockResolvedValue({ last_read_at: there / 1000 })
    await askRead([{ id: 'river', at: there + 20_000, agent: 'default' }])
    expect(looksNew('river', there + 20_000)).toBe(true)
    await askRead([{ id: 'river', at: there, agent: 'default' }])
    expect(api.get).toHaveBeenCalledOnce()
  })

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

it('keeps the read marks of two copies on their own servers', async () => {
  const {setHermesIds} = await import('@/hermes/instance')
  setHermesIds(['main','other'])
  const at = Date.now() - HOUR
  useSeen.setState({since:{main:0, other:0}})
  heardReads([{id:'copy',last_read_at:Date.now()/1000}], 'other')
  expect(isUnread(useSeen.getState(),'copy',at,'other~sky')).toBe(false)
  expect(isUnread(useSeen.getState(),'copy',at,'sky')).toBe(true)
})

it('checks a fast phone’s pending look against the right copy, even when another list arrives last', async () => {
  const { setHermesIds, noteHome } = await import('@/hermes/instance')
  setHermesIds(['main', 'other'])
  const there = Date.now() - 60_000
  const at = there + 10_000
  useSeen.setState({ since: { main: 0, other: 0 } })
  heardReads([{ id: 'both', last_read_at: at / 1000 }], 'main')
  markChatSeen('both', 'other~sky')
  noteHome('both', 'main')
  sharedLook('both', false, 'other~sky')
  api.get.mockResolvedValue({ last_read_at: there / 1000 })
  await askRead([{ id: 'both', at, agent: 'sky' }, { id: 'both', at, agent: 'other~sky' }])
  expect(api.get).toHaveBeenCalledOnce()
  expect(api.get.mock.calls[0][0]).toContain('profile=other~sky')
  expect(isUnread(useSeen.getState(), 'both', at, 'other~sky')).toBe(true)
  expect(isUnread(useSeen.getState(), 'both', at, 'sky')).toBe(false)
})

it('leaves saved and late read marks at the old address', async () => {
  const { setHermesIds } = await import('@/hermes/instance')
  const { forgetKeptFor } = await import('./kept')
  const { readsFor } = await import('./seen')
  setHermesIds(['main', 'other'])
  const rows = [{ id: 'morning', last_read_at: (Date.now() + HOUR) / 1000 }]
  readsFor('sky')(rows)
  const old = readsFor('other~sky')
  old(rows)
  forgetKeptFor('other')
  old(rows)
  const at = Date.now() + 10_000
  expect(isUnread(useSeen.getState(), 'morning', at, 'other~sky')).toBe(true)
  expect(isUnread(useSeen.getState(), 'morning', at, 'sky')).toBe(false)
})

it('keeps the last local look when a pre-look list arrives after it', async () => {
  const { readsFor } = await import('./seen')
  const completeList = readsFor('default')
  const now = Date.now()
  const old = now - 60_000
  markChatSeen('late-list')
  sharedLook('late-list')
  expect(looksNew('late-list', now - 10_000)).toBe(false)
  completeList([{ id: 'late-list', last_read_at: old / 1000 }])
  expect(looksNew('late-list', now - 10_000)).toBe(false)
})
