import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Profile } from './agents'

vi.mock('@/hermes/rest', () => ({ api: { get: vi.fn() } }))
vi.mock('@/hermes/compat', () => ({ listProfiles: vi.fn(), listProfileNames: vi.fn() }))
vi.mock('@/hermes/gateway', () => ({ rpc: vi.fn(), gateway: {} }))
vi.mock('./routines', () => ({ runOf: vi.fn(async () => null), chatOfRoutine: vi.fn(), fetchRunResult: vi.fn(), knowRun: vi.fn() }))
vi.mock('./timezone', () => ({ ensureAgentTimezone: vi.fn(async () => '') }))
vi.mock('./toolsets', () => ({ hideDesktopToolsets: vi.fn(async () => {}) }))
vi.mock('./umbrel-context', () => ({ ensureUmbrelContext: vi.fn(async () => {}) }))
vi.mock('./umbrel-mcp', () => ({ ensureUmbrelMcp: vi.fn(async () => {}) }))
vi.mock('./mail', () => ({ forgetInheritedMail: vi.fn(async () => {}) }))

const { placeLastChats, toAgent } = await import('./agents')
const { api } = (await import('@/hermes/rest')) as unknown as { api: { get: ReturnType<typeof vi.fn> } }

const now = Date.now() / 1000
const profile = (last: Profile['last_session']): Profile => ({ name: 'default', is_default: true, last_session: last })
const trip = { id: 'trip', title: 'Lisbon trip', preview: 'Plan the trip', started_at: now - 3600, last_active: now - 600, message_count: 4, source: 'desktop' }

beforeEach(() => {
  api.get.mockReset().mockResolvedValue({ sessions: [trip] })
})

describe('an agent’s newest chat, on Home', () => {
  it('is the newest one something was said in, past one nothing has been said in yet', async () => {
    // What the Hermes Agent dashboard's Chat page leaves each time it's opened.
    const [placed] = await placeLastChats([profile({ id: 'blank', title: '', started_at: now, last_active: now, message_count: 0, source: 'tui' })])
    expect(toAgent(placed).lastChat).toMatchObject({ id: 'trip', title: 'Lisbon trip', at: trip.last_active * 1000 })
    expect(api.get.mock.calls[0][0]).toContain('min_messages=1')
  })

  it('is none when nothing has been said in any of its chats', async () => {
    api.get.mockResolvedValue({ sessions: [] })
    const [placed] = await placeLastChats([profile({ id: 'blank', message_count: 0, started_at: now })])
    expect(toAgent(placed).lastChat).toBeUndefined()
  })

  it('is the one Hermes names when something was said in it, without asking again', async () => {
    const [placed] = await placeLastChats([profile({ ...trip, preview: 'Packed' })])
    expect(toAgent(placed).lastChat).toMatchObject({ id: 'trip' })
    expect(api.get).not.toHaveBeenCalled()
  })

  it('is the one Hermes names when Hermes doesn’t say how many messages it has', async () => {
    const { message_count: _, ...older } = trip
    const [placed] = await placeLastChats([profile(older)])
    expect(toAgent(placed).lastChat).toMatchObject({ id: 'trip' })
    expect(api.get).not.toHaveBeenCalled()
  })
})
