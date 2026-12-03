import { beforeEach, describe, expect, it, vi } from 'vitest'

// A Hermes with a few agents, each with its own keys and model servers, the way
// Hermes keeps them: what Murmur does to one agent never reaches another by itself.
// Handing on a model server, and catching up, are Murmur's server's to do
// (server/services.test.ts): here, only that the app asks it to.

vi.mock('@/hermes/rest', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  hermesHeaders: (headers: Record<string, string> = {}, hermes: string | null) => (hermes ? { ...headers, 'x-murmur-hermes': hermes } : headers),
  HermesError: class extends Error {
    constructor(
      message: string,
      public status: number,
    ) {
      super(message)
    }
  },
}))
vi.mock('@/hermes/gateway', () => ({ rpc: vi.fn(async () => ({})) }))
vi.mock('@/hermes/compat', () => ({ listProfiles: vi.fn() }))
vi.mock('@/features/model/use-models', () => ({ freshenModels: vi.fn() }))

// Fresh for each test, with nothing remembered about which agents are in step.
let api: typeof import('@/hermes/rest').api
let HermesError: typeof import('@/hermes/rest').HermesError
let listProfiles: typeof import('@/hermes/compat').listProfiles
let models: typeof import('./models')
let shareServicesWith: typeof import('./shared-services').shareServicesWith

type Server = { id: string; name: string; base_url: string; model: string; models: string[]; key?: string; keyEnv?: string }
type Agent = { env: Record<string, string>; servers: Server[]; provider: string; model: string }

const PROVIDERS: Record<string, string> = { OPENROUTER_API_KEY: 'openrouter', ANTHROPIC_API_KEY: 'anthropic' }
let agents: Record<string, Agent>
/** What the app asked Murmur's server to hand on, and which agents it says are left behind. */
let asked: { hermes?: string; share: unknown }[]
let behind: string[]

const agent = (over: Partial<Agent> = {}): Agent => ({ env: {}, servers: [], provider: '', model: '', ...over })
const fake = { id: 'fake', name: 'Fake model', base_url: 'http://fake:4101/v1', model: 'small', models: ['small', 'large'] }

/** Which agent a path names: its ?profile=, or the main agent. */
function split(path: string) {
  const url = new URL(path, 'http://hermes')
  return { path: url.pathname, who: url.searchParams.get('profile') ?? 'default', params: url.searchParams }
}

const notFound = () => new (HermesError as unknown as new (m: string, s: number) => Error)('Not found', 404)

function serve() {
  vi.mocked(listProfiles).mockImplementation(async () =>
    Object.entries(agents).map(([name, a]) => ({ name, is_default: name === 'default', provider: a.provider, model: a.model })),
  )
  vi.mocked(api.get).mockImplementation(async (raw: string) => {
    const { path, who, params } = split(raw)
    const a = agents[who]
    if (path === '/api/env')
      return Object.fromEntries(
        [...Object.keys(PROVIDERS), ...Object.keys(a.env)].map((k) => [
          k,
          { is_set: k in a.env, category: k in PROVIDERS ? 'provider' : 'custom', provider: PROVIDERS[k], redacted_value: a.env[k] ? `«redacted:sk-...${a.env[k].slice(-4)}»` : null },
        ]),
      )
    if (path === '/api/providers/custom-endpoints') return { endpoints: a.servers.map((s) => row(s, a)) }
    if (path === '/api/providers/oauth') return { providers: [] }
    if (path === '/api/model/options') return options(a)
    if (path === '/api/model/recommended-default') return { model: options(a).providers.find((p) => p.slug === params.get('provider'))?.models[0] ?? '' }
    throw new Error(`GET ${raw}`)
  })
  vi.mocked(api.put).mockImplementation(async (raw: string, body: unknown) => {
    const { path, who } = split(raw)
    const { key, value } = body as { key: string; value: string }
    if (path === '/api/env') return void (agents[who].env[key] = value)
    throw new Error(`PUT ${raw}`)
  })
  vi.mocked(api.delete).mockImplementation(async (raw: string, body: unknown) => {
    const { path, who } = split(raw)
    const a = agents[who]
    if (path === '/api/env') {
      const { key } = body as { key: string }
      if (!(key in a.env)) throw notFound()
      delete a.env[key]
      if (PROVIDERS[key] === a.provider) a.provider = ''
      return
    }
    const id = /^\/api\/providers\/custom-endpoints\/(.+)$/.exec(path)?.[1]
    if (id) {
      if (!a.servers.some((s) => s.id === id)) throw notFound()
      a.servers = a.servers.filter((s) => s.id !== id)
      // Hermes leaves an agent thinking with it with no model at all.
      if (a.provider === id) a.provider = ''
      return
    }
    throw new Error(`DELETE ${raw}`)
  })
  vi.mocked(api.post).mockImplementation(async (raw: string, body: unknown) => {
    const { path, who } = split(raw)
    const a = agents[who]
    const b = body as Record<string, unknown>
    if (path === '/api/providers/validate') return { ok: true, reachable: true, models: ['small', 'large'], resolved_base_url: b.value }
    if (path === '/api/model/set') {
      const t = agents[(b.profile as string) ?? 'default']
      Object.assign(t, { provider: b.provider, model: b.model })
      return { ok: true }
    }
    if (path === '/api/providers/custom-endpoints') {
      const was = a.servers.find((s) => s.id === b.id)
      if (was && was.key && b.api_key === undefined && new URL(was.base_url).origin !== new URL(b.base_url as string).origin)
        throw new Error('The saved API key is for another address')
      const keyEnv = `HERMES_PROVIDER_${String(b.id).toUpperCase()}_API_KEY`
      const key = b.api_key === undefined ? was?.key : (b.api_key as string) || undefined
      if (key) a.env[keyEnv] = key
      else delete a.env[keyEnv]
      const saved: Server = { id: b.id as string, name: b.name as string, base_url: b.base_url as string, model: b.model as string, models: b.models as string[], key, keyEnv: key ? keyEnv : undefined }
      a.servers = [...a.servers.filter((s) => s.id !== b.id), saved]
      if (b.make_default) Object.assign(a, { provider: saved.id, model: saved.model })
      return { ok: true, id: saved.id, endpoints: a.servers.map((s) => row(s, a)) }
    }
    throw new Error(`POST ${raw}`)
  })
}

const row = (s: Server, a: Agent) => ({
  id: s.id,
  name: s.name,
  base_url: s.base_url,
  model: s.model,
  models: s.models,
  has_api_key: !!s.key,
  api_key_preview: s.keyEnv ? `\${${s.keyEnv}}` : null,
  is_current: a.provider === s.id,
})

/** What Hermes offers an agent: a service for each key it has, and each of its model servers. */
function options(a: Agent) {
  const keyed = Object.keys(a.env)
    .filter((k) => k in PROVIDERS)
    .map((k) => ({ slug: PROVIDERS[k], name: PROVIDERS[k], models: [`${PROVIDERS[k]}-model`] }))
  const providers = [...keyed, ...a.servers.map((s) => ({ slug: s.id, name: s.name, models: s.models }))].map((p) => ({
    ...p,
    authenticated: true,
    is_current: p.slug === a.provider,
  }))
  return { model: a.model, provider: a.provider, providers }
}

const has = (who: string) => ({ keys: Object.keys(agents[who].env), servers: agents[who].servers.map((s) => `${s.name} ${s.base_url}${s.key ? ` (${s.key})` : ''}`) })

beforeEach(async () => {
  vi.resetModules()
  ;({ api, HermesError } = await import('@/hermes/rest'))
  ;({ listProfiles } = await import('@/hermes/compat'))
  models = await import('./models')
  ;({ shareServicesWith } = await import('./shared-services'))
  asked = []
  behind = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      if (url !== '/murmur/services/share') throw new Error(`fetch ${url}`)
      asked.push({ hermes: (init.headers as Record<string, string>)['x-murmur-hermes'], share: JSON.parse(String(init.body)) })
      return new Response(JSON.stringify({ behind }), { status: 200 })
    }),
  )
  agents = {
    default: agent({ servers: [{ ...fake }], provider: 'fake', model: 'small' }),
    atlas: agent({ servers: [{ ...fake }], provider: 'fake', model: 'large' }),
    nova: agent(),
  }
  serve()
})

describe('connecting a service in Settings', () => {
  it('gives a key to every agent on that Hermes', async () => {
    await models.connectApiKey(null, 'openrouter', 'sk-or-1c65')
    for (const who of ['default', 'atlas', 'nova']) expect(agents[who].env.OPENROUTER_API_KEY, who).toBe('sk-or-1c65')
    // The main agent thinks with it; the others keep what they were thinking with.
    expect(agents.default).toMatchObject({ provider: 'openrouter' })
    expect(agents.atlas).toMatchObject({ provider: 'fake', model: 'large' })
  })

  it('has Murmur’s server give a model server to every agent, with the key typed for it', async () => {
    await models.connectServer(null, { name: 'Ollama', baseUrl: 'http://box:11434/v1', models: [], apiKey: 'k-ollama' }, { id: 'large', size: null, parameters: null })
    const id = agents.default.servers.find((s) => s.name === 'Ollama')!.id
    expect(agents.default.provider).toBe(id)
    expect(asked).toEqual([{ share: { server: id, apiKey: 'k-ollama' } }])
  })

  it('has every agent’s copy of a server moved with it', async () => {
    const service = (await models.readModels(null)).services.find((s) => s.slug === 'fake')!
    await models.updateServer(null, service, { address: 'http://moved:4101/v1' }, 'small')
    expect(has('default').servers).toEqual(['Fake model http://moved:4101/v1'])
    expect(asked).toEqual([{ share: { server: 'fake', before: 'http://fake:4101/v1' } }])
  })

  it('asks the Hermes the service is on', async () => {
    await models.connectServer('h2', { name: 'Ollama', baseUrl: 'http://box:11434/v1', models: [] }, { id: 'large', size: null, parameters: null })
    expect(asked).toEqual([expect.objectContaining({ hermes: 'h2' })])
  })
})

describe('disconnecting a service in Settings', () => {
  it('takes a key from every agent, and moves each one thinking with it to the main agent’s model', async () => {
    for (const who of ['default', 'atlas']) agents[who].env.OPENROUTER_API_KEY = 'sk-or-1c65'
    agents.atlas.provider = 'openrouter'
    const service = (await models.readModels(null)).services.find((s) => s.slug === 'openrouter')!
    await models.disconnect(null, service)
    for (const who of ['default', 'atlas', 'nova']) expect(agents[who].env, who).not.toHaveProperty('OPENROUTER_API_KEY')
    expect(agents.atlas).toMatchObject({ provider: 'fake', model: 'small' })
  })

  it('takes a model server from every agent, and the ones thinking with it move on', async () => {
    agents.default.servers.push({ id: 'box', name: 'Ollama', base_url: 'http://box:11434/v1', model: 'qwen', models: ['qwen'] })
    agents.atlas.servers.push({ id: 'box', name: 'Ollama', base_url: 'http://box:11434/v1', model: 'qwen', models: ['qwen'] })
    Object.assign(agents.atlas, { provider: 'box', model: 'qwen' })
    const service = (await models.readModels(null)).services.find((s) => s.slug === 'box')!
    await models.disconnect(null, service)
    for (const who of ['default', 'atlas']) expect(has(who).servers, who).toEqual(['Fake model http://fake:4101/v1'])
    expect(agents.atlas).toMatchObject({ provider: 'fake', model: 'small' })
  })

  it('leaves it connected everywhere it can, to try again, when another agent can’t let go', async () => {
    for (const who of ['default', 'atlas']) agents[who].env.OPENROUTER_API_KEY = 'sk-or-1c65'
    const service = (await models.readModels(null)).services.find((s) => s.slug === 'openrouter')!
    const del = vi.mocked(api.delete).getMockImplementation()!
    vi.mocked(api.delete).mockImplementation(async (path, body) => {
      if (path.includes('profile=atlas')) throw new Error('.env is locked')
      return del(path, body)
    })
    await expect(models.disconnect(null, service)).rejects.toThrow('Couldn’t disconnect openrouter. Try again.')
    expect(agents.default.env).toHaveProperty('OPENROUTER_API_KEY')
  })
})

describe('agents made before, or in another app', () => {
  it('catch up through Murmur’s server, and once in step aren’t asked about again for a while', async () => {
    await shareServicesWith('nova')
    expect(asked).toEqual([{ share: { agents: ['nova'] } }])
    await shareServicesWith('nova')
    expect(asked).toHaveLength(1)
  })

  it('are asked about again when they couldn’t be given everything', async () => {
    behind = ['nova']
    await shareServicesWith('nova')
    behind = []
    await shareServicesWith('nova')
    await shareServicesWith('nova')
    expect(asked).toHaveLength(2)
  })

  it('are asked about again after a model server couldn’t reach them', async () => {
    await shareServicesWith('nova')
    behind = ['nova']
    await models.connectServer(null, { name: 'Ollama', baseUrl: 'http://box:11434/v1', models: [] }, { id: 'large', size: null, parameters: null })
    behind = []
    await shareServicesWith('nova')
    expect(asked.map((a) => a.share)).toEqual([{ agents: ['nova'] }, expect.objectContaining({ server: expect.any(String) }), { agents: ['nova'] }])
  })
})
