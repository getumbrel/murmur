import { beforeEach, describe, expect, it, vi } from 'vitest'

const rpc = vi.fn((..._args: unknown[]) => Promise.resolve({}))
const heard: ((ev: unknown) => void)[] = []
vi.mock('@/hermes/gateway', () => ({
  rpc: (...args: unknown[]) => rpc(...args),
  gateway: { onEvent: (fn: (ev: unknown) => void) => heard.push(fn), onState: () => {} },
}))
const config = vi.fn(() => Promise.resolve({ browser: { headed: true } }))
vi.mock('@/hermes/rest', () => ({ api: { get: () => config(), put: vi.fn() } }))

const { SCREEN_PLUGIN_SOURCE, addScreenPlugin, syncScreens } = await import('./screen')

describe('murmur-screen for a Hermes without it', () => {
  it('is installed with Hermes’s own installer, at the pinned commit, once however often it’s asked for', async () => {
    await Promise.all([addScreenPlugin('scout'), addScreenPlugin('scout')])
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledWith(
      'plugins.manage',
      {
        action: 'install',
        identifier: 'getumbrel/hermes-agent-umbrel/umbrel-context/plugins/murmur-screen',
        ref: SCREEN_PLUGIN_SOURCE.ref,
        enable: true,
        profile: 'scout',
      },
      300_000,
    )
  })

  it('is pinned to a full commit, the only ref Hermes’s installer takes', () => {
    expect(SCREEN_PLUGIN_SOURCE.ref).toMatch(/^[0-9a-f]{40}$/)
  })

  it('stays quiet when it can’t be added, and tries again next time', async () => {
    rpc.mockClear()
    rpc.mockRejectedValueOnce(new Error('no way to github.com'))
    await expect(addScreenPlugin('default')).resolves.toBeUndefined()
    await addScreenPlugin('default')
    expect(rpc).toHaveBeenCalledTimes(2)
  })
})

describe('an agent’s copy of murmur-screen, as Murmur puts its agents in step', () => {
  /** What Hermes was asked to change, for an agent whose browser shows and that has this copy. */
  async function changes(copy: { version: string; pinned_sha?: string }) {
    rpc.mockImplementation((method, params) => {
      if (method === 'display.status')
        return Promise.resolve({
          profile: 'default',
          profile_key: '/hermes',
          installed: true,
          lease: { holder: 'agent' },
        })
      const { action } = params as { action: string }
      return Promise.resolve(
        action === 'list' ? { plugins: [{ key: 'murmur-screen', status: 'enabled', ...copy }] } : {},
      )
    })
    await syncScreens(['default'])
    return rpc.mock.calls
      .map(([, params]) => params as { action?: string })
      .filter((p) => p.action && p.action !== 'list')
  }

  beforeEach(() => void rpc.mockReset())

  it('gives way to the one this Murmur comes with, when Murmur added it: Hermes leaves a pinned plugin as it is', async () => {
    expect(await changes({ version: '1.0.0', pinned_sha: 'a'.repeat(40) })).toEqual([
      expect.objectContaining({ action: 'install', ref: SCREEN_PLUGIN_SOURCE.ref, force: true, profile: 'default' }),
    ])
  })

  it('stays when it’s that one, or a newer Murmur’s, or came with Hermes', async () => {
    const pinned_sha = SCREEN_PLUGIN_SOURCE.ref
    expect(await changes({ version: SCREEN_PLUGIN_SOURCE.version, pinned_sha })).toEqual([])
    expect(await changes({ version: '99.0.0', pinned_sha })).toEqual([])
    expect(await changes({ version: '1.0.0' })).toEqual([])
  })
})
