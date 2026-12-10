import { beforeEach, describe, expect, it, vi } from 'vitest'
import { JsonRpcGatewayError } from './vendor/json-rpc-channel'

vi.mock('./gateway', () => ({ rpc: vi.fn() }))
const { rpc } = (await import('./gateway')) as unknown as { rpc: ReturnType<typeof vi.fn> }
const { togglePlugin } = await import('./plugins')

const changed = () => new JsonRpcGatewayError('Plugin configuration changed since this selection was read; retry.', { code: 5026 })

beforeEach(() => {
  rpc.mockReset()
})

describe('switching a plugin on', () => {
  it('tries once more when Hermes’s plugin settings changed under it', async () => {
    rpc.mockRejectedValueOnce(changed()).mockResolvedValueOnce({ ok: true })
    expect(await togglePlugin('default', 'murmur-screen', true)).toEqual({ ok: true })
    expect(rpc).toHaveBeenCalledTimes(2)
    expect(rpc).toHaveBeenLastCalledWith('plugins.manage', { action: 'toggle', key: 'murmur-screen', enable: true, profile: 'default' })
  })

  it('tries only once more', async () => {
    rpc.mockRejectedValue(changed())
    await expect(togglePlugin('default', 'murmur-screen', true)).rejects.toThrow('retry')
    expect(rpc).toHaveBeenCalledTimes(2)
  })

  it('doesn’t try again when Hermes can’t do it at all', async () => {
    rpc.mockRejectedValue(new Error('Lost connection to Hermes'))
    await expect(togglePlugin('default', 'murmur-screen', true)).rejects.toThrow('Lost connection')
    expect(rpc).toHaveBeenCalledTimes(1)
  })
})
