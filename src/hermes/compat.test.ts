import { beforeEach, describe, expect, it, vi } from 'vitest'

const rpc = vi.fn()
const get = vi.fn()
let model = 'gateway'
vi.mock('./gateway', () => ({ rpc: (...a: unknown[]) => rpc(...a), isOpen: () => true, chatModel: () => model }))
vi.mock('./rest', () => ({ api: { get: (...a: unknown[]) => get(...a) }, on: () => undefined, within: () => undefined }))
vi.mock('./instance', () => ({ agentIdOn: (_h: unknown, name: string) => name, firstHermes: () => null, hermesIds: () => [] }))

const { listProfiles } = await import('./compat')

beforeEach(() => {
  rpc.mockReset()
  get.mockReset()
  model = 'gateway'
})

describe('an agent’s list', () => {
  it('fills in what the other agents think with, which a gateway Hermes leaves out, from its dashboard', async () => {
    rpc.mockResolvedValue({
      profiles: [
        { name: 'default', is_default: true, model: 'gpt-5', provider: 'openai', ui_meta: { murmur: { hue: 10 } } },
        { name: 'scout', is_default: false, model: '', provider: '', ui_meta: { murmur: { hue: 20 } } },
      ],
    })
    get.mockResolvedValue({ profiles: [{ name: 'default', is_default: true, model: 'gpt-5', provider: 'openai' }, { name: 'scout', is_default: false, model: 'qwen', provider: 'local' }] })
    expect(await listProfiles()).toEqual([
      { name: 'default', is_default: true, model: 'gpt-5', provider: 'openai', ui_meta: { murmur: { hue: 10 } } },
      { name: 'scout', is_default: false, model: 'qwen', provider: 'local', ui_meta: { murmur: { hue: 20 } } },
    ])
  })

  it('asks nothing more of a Hermes that says them', async () => {
    rpc.mockResolvedValue({ profiles: [{ name: 'default', is_default: true, model: 'gpt-5' }, { name: 'scout', is_default: false, model: 'qwen' }] })
    await listProfiles()
    expect(get).not.toHaveBeenCalled()
  })

  it('asks nothing more where the dashboard keeps the chats: an agent without a model there has none', async () => {
    model = 'legacy'
    rpc.mockResolvedValue({ profiles: [{ name: 'default', is_default: true, model: 'gpt-5' }, { name: 'scout', is_default: false, model: '' }] })
    expect((await listProfiles()).map((p) => p.model)).toEqual(['gpt-5', ''])
    expect(get).not.toHaveBeenCalled()
  })

  it('is still the list when the dashboard can’t say', async () => {
    rpc.mockResolvedValue({ profiles: [{ name: 'scout', is_default: false, model: '' }] })
    get.mockRejectedValue(new Error('offline'))
    expect(await listProfiles()).toEqual([{ name: 'scout', is_default: false, model: '' }])
  })
})

describe('when an agent’s newest chat last moved', () => {
  const chat = (said: Record<string, unknown>) => ({
    profiles: [{ name: 'default', is_default: true, model: 'gpt-5', last_session: { id: 'local-a', last_active: 100, message_count: 1, preview: 'Hi', ...said } }],
  })
  const row = (last_active: number) => (url: string) =>
    url.startsWith('/api/sessions/local-a') ? Promise.resolve({ id: 'local-a', last_active }) : Promise.reject(new Error(url))
  const lastActive = async () => ((await listProfiles({ include_sessions: true }))[0].last_session as { last_active: number }).last_active

  it('is when its reply landed on a gateway Hermes, whose list says when the turn began', async () => {
    rpc.mockResolvedValue(chat({ id: 'local-a', preview: 'One', message_count: 2 }))
    get.mockImplementation(row(130))
    expect(await lastActive()).toBe(130)
    expect(get).toHaveBeenCalledWith('/api/sessions/local-a?profile=default', undefined)
  })

  it('is asked of the chat once each time the list says something new of it', async () => {
    rpc.mockResolvedValue(chat({ id: 'local-a', preview: 'Two', message_count: 2 }))
    get.mockImplementation(row(140))
    await lastActive()
    await lastActive()
    expect(get).toHaveBeenCalledTimes(1)
    rpc.mockResolvedValue(chat({ id: 'local-a', preview: 'Two, and three', message_count: 4 }))
    get.mockImplementation(row(170))
    expect(await lastActive()).toBe(170)
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('is what the list says when the chat can’t be read, and asked again next time', async () => {
    rpc.mockResolvedValue(chat({ id: 'local-a', preview: 'Four', message_count: 2 }))
    get.mockRejectedValue(new Error('offline'))
    expect(await lastActive()).toBe(100)
    get.mockImplementation(row(150))
    expect(await lastActive()).toBe(150)
  })

  it('never goes back on what the list says', async () => {
    rpc.mockResolvedValue(chat({ id: 'local-a', preview: 'Five', message_count: 2, last_active: 200 }))
    get.mockImplementation(row(150))
    expect(await lastActive()).toBe(200)
  })

  it('is as the list says where the dashboard keeps the chats, which counts the reply', async () => {
    model = 'legacy'
    rpc.mockResolvedValue(chat({ id: '20261208_1', preview: 'Six', message_count: 2 }))
    expect(await lastActive()).toBe(100)
    expect(get).not.toHaveBeenCalled()
  })
})

it.each(['gateway', 'legacy'])('keeps the hidden main chat’s pin across unchanged rosters on %s', async mode => {
  model = mode
  const main = { id: 'main-' + mode, message_count: 2, last_active: 100 }
  rpc.mockResolvedValue({ profiles: [{ name: 'default', is_default: true, canonical_session: main }] })
  const read = async () => (await listProfiles({ include_sessions: true }))[0].canonical_session
  get.mockResolvedValue({ last_active: 100, pinned: 1 })
  expect(await read()).toMatchObject({ pinned: true, last_active: 100 })
  expect(await read()).toMatchObject({ pinned: true })
  expect(get).toHaveBeenCalledTimes(1)
  const { forgetMoves } = await import('./compat')
  forgetMoves(null, { changes: [{ profile: 'default', seq: 1, session_ids: [main.id] }] })
  get.mockResolvedValue({ pinned: 0 })
  expect(await read()).toMatchObject({ pinned: false, last_active: 100 })
  expect(get).toHaveBeenCalledTimes(2)
})
