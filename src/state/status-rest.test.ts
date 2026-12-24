import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/hermes/gateway', () => ({ chatModel: vi.fn(() => 'gateway'), gateway: { stateOf: () => 'open', onEvent: vi.fn(), onState: vi.fn() }, rpc: vi.fn() }))
vi.mock('@/hermes/compat', () => ({ listEveryProfile: async () => [{ name: 'ada' }] }))
vi.mock('@/state/chats', () => ({ useChats: { getState: () => ({ chats: {} }), subscribe: vi.fn() } }))

describe('when a chat came to rest', () => {
  const [garden, soup] = ['chat/ada/garden', 'chat/ada/soup']

  /** A page just opened, with these at work. */
  async function open(...atWork: string[]) {
    vi.resetModules()
    let look = () => {}
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: (_: string, fn: () => void) => void (look = fn) })
    const { gateway, rpc } = await import('@/hermes/gateway')
    const working = (...ids: string[]) =>
      void vi.mocked(rpc).mockResolvedValue({ sessions: ids.map((id) => ({ session_key: id, profile: 'ada', status: 'working', title: '' })) })
    working(...atWork)
    const page = await import('./status')
    page.wireStatus()
    const line = vi.mocked(gateway.onState).mock.lastCall![0] as (state: string, hermes: string | null) => void
    return { ...page, working, look: () => look(), line }
  }
  afterEach(() => void vi.unstubAllGlobals())

  it('isn’t where a list first shows it on a page just opened, if it’s still at work', async () => {
    // You asked it something and left. Its agent has done a few things since, and each moved it.
    const { working, settledAt, restedAt, refreshActivity } = await open('garden')
    settledAt(garden, 5_000, undefined)
    settledAt(soup, 4_000, undefined)
    expect([restedAt(garden), restedAt(soup)]).toEqual([undefined, undefined])
    await refreshActivity()
    expect([restedAt(garden), restedAt(soup)]).toEqual([undefined, 4_000])
    settledAt(garden, 6_000, 'working')
    expect(restedAt(garden)).toBeUndefined()
    // Its reply lands, and then it's asked something else.
    working()
    await refreshActivity()
    settledAt(garden, 7_000, undefined)
    settledAt(garden, 8_000, 'working')
    expect(restedAt(garden)).toBe(7_000)
  })

  it.each(['looked away', 'lost the line'])('is where it was before you %s, if it’s at work as you come back', async (left) => {
    const { working, settledAt, restedAt, refreshActivity, look, line } = await open()
    await refreshActivity()
    settledAt(garden, 5_000, undefined)
    // Asked something from another device since. The list says it has moved before Hermes says it's at work.
    working('garden')
    if (left === 'looked away') look()
    else for (const state of ['closed', 'open']) line(state, null)
    settledAt(garden, 6_000, undefined)
    await refreshActivity()
    expect(restedAt(garden)).toBe(5_000)
  })
})
