import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/hermes/rest', () => ({ api: {}, on: () => undefined }))
vi.mock('@/lib/upkeep', () => ({ upkeep: () => {}, rememberedSet: () => new Set() }))
const hostedAppsAllowed = vi.fn(async () => false)
vi.mock('./hosted-apps-consent', () => ({ hostedAppsAllowed }))

// Whether the agent's Hermes runs models where they read slowly (an Umbrel's CPU or integrated graphics).
const readsSlowlyOn = vi.fn(async (_hermes: string | null) => true)
vi.mock('./local-runtime', () => ({ readsSlowlyOn }))

// Hermes's default tool-search list, as /api/config/defaults would have it (none: an older Hermes that doesn't say).
let defaults: string[] | undefined
vi.mock('./tool-search', async (actual) => ({
  ...(await actual<typeof import('./tool-search')>()),
  readDefaultDefer: async () => defaults,
}))

const { allowHostedApps, hideDesktopToolsets, murmurDefer, murmurDisplay, withHiddenToolsets } = await import('./toolsets')
const { LIGHT } = await import('./long-chats')
const { LIGHT_TOOLS } = await import('./tool-search')
const { api } = (await import('@/hermes/rest')) as unknown as { api: Record<string, unknown> }

beforeEach(() => {
  hostedAppsAllowed.mockClear()
  defaults = undefined
})

describe('toolsets Murmur can’t show', () => {
  it('are added to what the agent already switched off', () => {
    expect(withHiddenToolsets(undefined)).toEqual(['catalog', 'project', 'connections'])
    expect(withHiddenToolsets(['browser'])).toEqual(['browser', 'catalog', 'project', 'connections'])
    expect(withHiddenToolsets('browser')).toEqual(['browser', 'catalog', 'project', 'connections'])
    expect(withHiddenToolsets(['project'])).toEqual(['project', 'catalog', 'connections'])
  })

  it('leave a list that has them', () => {
    expect(withHiddenToolsets(['project', 'catalog', 'connections', 'browser'])).toBeNull()
  })
})

describe('apps through Nous', () => {
  it('stay out of reach until the person agrees, since an agent could make a Nous account otherwise', () => {
    expect(withHiddenToolsets(['catalog', 'project'], false)).toEqual(['catalog', 'project', 'connections'])
  })

  it('come within reach once they agree, keeping what else was switched off', () => {
    expect(withHiddenToolsets(['browser', 'connections', 'catalog', 'project'], true)).toEqual([
      'browser',
      'catalog',
      'project',
    ])
    expect(withHiddenToolsets(undefined, true)).toEqual(['catalog', 'project'])
    expect(withHiddenToolsets(['catalog', 'project'], true)).toBeNull()
  })
})

describe('desktop tips, tours and reactions', () => {
  it('switch tips and tours off and reactions on', () => {
    expect(murmurDisplay(undefined)).toEqual({ in_app_tips: false, in_app_tours: false, message_reactions: true })
    expect(murmurDisplay({ in_app_tips: true, message_reactions: true })).toEqual({
      in_app_tips: false,
      in_app_tours: false,
    })
  })

  it('leave an agent that was set not to react', () => {
    expect(murmurDisplay({ in_app_tips: false, in_app_tours: false, message_reactions: false })).toBeNull()
    // Steps have to reach Murmur as they happen.
    expect(murmurDisplay({ in_app_tips: false, in_app_tours: false, message_reactions: true, tool_progress: 'off' })).toEqual({ tool_progress: 'all' })
    expect(murmurDisplay({ in_app_tips: false, in_app_tours: false, message_reactions: true, tool_progress: 'new' })).toBeNull()
  })
})

describe('the plan', () => {
  const DEFAULTS = ['image_generate', 'manage_catalog', 'todo_list']

  it('comes out of the agent’s tool search, so it can make one without looking for it', () => {
    expect(murmurDefer(undefined, DEFAULTS)).toEqual(['image_generate', 'manage_catalog'])
    expect(murmurDefer(DEFAULTS, DEFAULTS)).toEqual(['image_generate', 'manage_catalog'])
  })

  it('leaves the image tool out once pictures took it out', () => {
    expect(murmurDefer(['manage_catalog', 'todo_list'], DEFAULTS)).toEqual(['manage_catalog'])
    expect(murmurDefer(['manage_catalog'], DEFAULTS)).toBeNull()
  })

  it('stays to hand where a model reads slowly, as the rarer tools go behind the search', () => {
    expect(murmurDefer(undefined, DEFAULTS, true)).toEqual(['image_generate', 'manage_catalog', ...LIGHT_TOOLS])
    expect(murmurDefer(['manage_catalog', ...LIGHT_TOOLS], DEFAULTS, true)).toBeNull()
    // On another model they come back; when Hermes can't say which model, they stay put.
    expect(murmurDefer(['manage_catalog', ...LIGHT_TOOLS], DEFAULTS, false)).toEqual(['manage_catalog'])
    expect(murmurDefer(['manage_catalog', ...LIGHT_TOOLS], DEFAULTS)).toBeNull()
  })
})

describe('an agent’s config', () => {
  it('gets only the keys Murmur changes, merged into what’s there', async () => {
    const put = vi.fn(async (..._: unknown[]) => ({ ok: true }))
    Object.assign(api, {
      get: async () => ({ agent: { disabled_toolsets: ['browser'] }, display: { in_app_tips: false } }),
      put,
    })
    await hideDesktopToolsets('scout')
    expect(hostedAppsAllowed).toHaveBeenCalled()
    expect(put).toHaveBeenCalledWith('/api/config?profile=scout', {
      config: {
        agent: { disabled_toolsets: ['browser', 'catalog', 'project', 'connections'] },
        display: { in_app_tours: false, message_reactions: true },
        compression: LIGHT,
      },
    })
  })

  it('is left alone once it’s in step', async () => {
    const put = vi.fn()
    Object.assign(api, {
      get: async () => ({
        agent: { disabled_toolsets: ['catalog', 'project', 'connections'] },
        display: { in_app_tips: false, in_app_tours: false, message_reactions: true },
        compression: LIGHT,
      }),
      put,
    })
    await hideDesktopToolsets('atlas')
    expect(put).not.toHaveBeenCalled()
  })

  it('gets apps through Nous back for every agent once the person agrees', async () => {
    const put = vi.fn(async (..._: unknown[]) => ({ ok: true }))
    Object.assign(api, {
      get: async () => ({
        agent: { disabled_toolsets: ['catalog', 'project', 'connections'] },
        display: { in_app_tips: false, in_app_tours: false, message_reactions: true },
        compression: LIGHT,
      }),
      put,
    })
    await allowHostedApps(['default', 'scout'])
    expect(hostedAppsAllowed).not.toHaveBeenCalled()
    expect(put.mock.calls).toEqual([
      ['/api/config?profile=default', { config: { agent: { disabled_toolsets: ['catalog', 'project'] } } }],
      ['/api/config?profile=scout', { config: { agent: { disabled_toolsets: ['catalog', 'project'] } } }],
    ])
  })

  it('gets the plan to hand in the same write', async () => {
    defaults = ['image_generate', 'todo_list']
    const put = vi.fn(async (..._: unknown[]) => ({ ok: true }))
    Object.assign(api, {
      get: async () => ({
        agent: { disabled_toolsets: ['catalog', 'project', 'connections'] },
        display: { in_app_tips: false, in_app_tours: false, message_reactions: true },
        compression: LIGHT,
      }),
      put,
    })
    await hideDesktopToolsets('basil')
    expect(put.mock.calls).toEqual([
      ['/api/config?profile=basil', { config: { tools: { tool_search: { defer: ['image_generate'] } } } }],
    ])
  })

  it('gives an agent on a model that reads slowly fewer tools to hand, and only there', async () => {
    defaults = ['image_generate', 'todo_list']
    const inStep = {
      agent: { disabled_toolsets: ['catalog', 'project', 'connections'] },
      display: { in_app_tips: false, in_app_tours: false, message_reactions: true },
      compression: LIGHT,
      tools: { tool_search: { defer: ['image_generate'] } },
    }
    const put = vi.fn(async (..._: unknown[]) => ({ ok: true }))
    // Hermes's config names only the model ("model": "Qwen3.5-4B-Q4_K_M"); its model options say whose it is.
    let provider: string | Error = 'llamacpp'
    const get = vi.fn(async (path: string) => {
      if (!path.startsWith('/api/model/options')) return { ...inStep, model: 'Qwen3.5-4B-Q4_K_M' }
      if (provider instanceof Error) throw provider
      return { provider, model: 'Qwen3.5-4B-Q4_K_M', providers: [] }
    })
    Object.assign(api, { get, put })
    await hideDesktopToolsets('scout')
    expect(get).toHaveBeenCalledWith('/api/model/options?profile=scout')
    expect(put.mock.calls).toEqual([
      ['/api/config?profile=scout', { config: { tools: { tool_search: { defer: ['image_generate', ...LIGHT_TOOLS] } } } }],
    ])

    // Where models read quickly (a Mac), or on a model elsewhere, or when Hermes can't say, nothing changes.
    put.mockClear()
    readsSlowlyOn.mockResolvedValueOnce(false)
    await hideDesktopToolsets('scout')
    provider = new Error('unreachable')
    await hideDesktopToolsets('scout')
    provider = 'openai-codex'
    await hideDesktopToolsets('scout')
    expect(put).not.toHaveBeenCalled()

    // The roster already knows: then Hermes isn't asked.
    get.mockClear()
    await hideDesktopToolsets('scout', false, true)
    expect(get).not.toHaveBeenCalledWith('/api/model/options?profile=scout')
    expect(put.mock.calls).toEqual([
      ['/api/config?profile=scout', { config: { tools: { tool_search: { defer: ['image_generate', ...LIGHT_TOOLS] } } } }],
    ])
  })

  it('keeps long chats light the way the main agent does, on an agent that has nothing of its own', async () => {
    const put = vi.fn(async (..._: unknown[]) => ({ ok: true }))
    const own: Record<string, unknown> = {
      default: { compression: { threshold: 0.5, threshold_tokens: 120_000, proactive_prune_tokens: 0 } },
      scout: { compression: { threshold_tokens: null } },
    }
    const get = vi.fn(async (path: string) => {
      const profile = new URLSearchParams(path.split('?')[1]).get('profile') ?? ''
      return {
        agent: { disabled_toolsets: ['catalog', 'project', 'connections'] },
        display: { in_app_tips: false, in_app_tours: false, message_reactions: true },
        ...(own[profile] as object),
      }
    })
    Object.assign(api, { get, put })
    await hideDesktopToolsets('scout')
    expect(get).toHaveBeenCalledWith('/api/config?profile=default&include_defaults=false')
    expect(put.mock.calls).toEqual([
      ['/api/config?profile=scout', { config: { compression: { threshold_tokens: 120_000, proactive_prune_tokens: 48_000 } } }],
    ])

    // The main agent fills in only what it has off, and reads no one else's.
    get.mockClear()
    put.mockClear()
    await hideDesktopToolsets('default')
    expect(get.mock.calls.filter(([path]) => path.startsWith('/api/config'))).toEqual([
      ['/api/config?profile=default&include_defaults=false'],
    ])
    expect(put.mock.calls).toEqual([['/api/config?profile=default', { config: { compression: { proactive_prune_tokens: 48_000 } } }]])
  })
})
