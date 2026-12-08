import { beforeEach, describe, expect, it, vi } from 'vitest'

const rpc = vi.fn()
const get = vi.fn()
let model = 'gateway'
vi.mock('./gateway', () => ({ rpc: (...a: unknown[]) => rpc(...a), isOpen: () => true, chatModel: () => model }))
vi.mock('./rest', () => ({ api: { get: (...a: unknown[]) => get(...a) }, on: () => undefined }))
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

  it('asks nothing more of a Hermes before 1.0, whose agents without a model have none', async () => {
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
