import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/hermes/rest', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  HermesError: class extends Error {},
}))
vi.mock('@/hermes/gateway', () => ({ rpc: vi.fn() }))
vi.mock('@/features/model/use-models', () => ({ freshenModels: vi.fn() }))
// Just the main agent here (shared-services.test.ts has a Hermes with several).
vi.mock('@/hermes/compat', () => ({ listProfiles: vi.fn(async () => [{ name: 'default', is_default: true }]) }))

const { disconnect, findLocalServers, readModels } = await import('./models')
const { api } = await import('@/hermes/rest')
const post = vi.mocked(api.post)
const get = vi.mocked(api.get)
const del = vi.mocked(api.delete)

/** Murmur's server finding `beside`, and Hermes reaching what `answers` lists, with its models. */
function network(beside: unknown[], answers: Record<string, string[]>) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ servers: beside }))))
  post.mockImplementation(async (_path: string, body: unknown) => {
    const url = (body as { value: string }).value
    const models = answers[url]
    return models ? { ok: true, reachable: true, models, resolved_base_url: url } : { ok: false, reachable: false }
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

describe('model servers Hermes can use without being told where', () => {
  it('Ollama and LM Studio on the computer Hermes runs on', async () => {
    network([], { 'http://localhost:11434/v1': ['qwen3:8b'], 'http://localhost:1234/v1': ['qwen3.5-9b'] })
    expect(await findLocalServers(null)).toEqual([
      { name: 'Ollama', baseUrl: 'http://localhost:11434/v1', models: [{ id: 'qwen3:8b', size: null, parameters: null }] },
      { name: 'LM Studio', baseUrl: 'http://localhost:1234/v1', models: [{ id: 'qwen3.5-9b', size: null, parameters: null }] },
    ])
  })

  it('from inside Docker, on the computer around it', async () => {
    network([], { 'http://host.docker.internal:11434/v1': ['qwen3:8b'] })
    expect(await findLocalServers(null)).toMatchObject([{ name: 'Ollama', baseUrl: 'http://host.docker.internal:11434/v1' }])
  })

  it('Ollama beside it on an Umbrel, with its sizes, once however many ways Hermes reaches it', async () => {
    const ollama = {
      name: 'Ollama',
      baseUrl: 'http://ollama_ollama_1:11434/v1',
      models: [{ id: 'llama3.2:3b', size: 2_019_393_189, parameters: '3.2B' }],
    }
    network([ollama], { 'http://ollama_ollama_1:11434/v1': ['llama3.2:3b'], 'http://host.docker.internal:11434/v1': ['llama3.2:3b'] })
    expect(await findLocalServers(null)).toEqual([ollama])
  })

  it('not what Murmur’s server can reach but Hermes can’t, like an Umbrel’s Ollama for a Hermes on a laptop', async () => {
    network([{ name: 'Ollama', baseUrl: 'http://ollama_ollama_1:11434/v1', models: [] }], {})
    expect(await findLocalServers(null)).toEqual([])
  })
})

/** A Hermes connected to these services, as its own lists say. */
function hermes({ oauth = [], env = {} }: { oauth?: unknown[]; env?: Record<string, unknown> }) {
  const options = {
    model: 'claude-sonnet-5-5',
    provider: 'anthropic',
    providers: [
      { slug: 'anthropic', name: 'Anthropic', is_current: true, authenticated: true, models: ['claude-sonnet-5-5'] },
      { slug: 'nous', name: 'Nous Portal', authenticated: true, models: ['hermes-5'] },
    ],
  }
  const answers: Record<string, unknown> = {
    '/api/model/options': options,
    '/api/providers/oauth': { providers: oauth },
    '/api/env': env,
    '/api/providers/custom-endpoints': { endpoints: [] },
  }
  get.mockImplementation(async (path: string) => answers[path])
}

const anthropic = (status: Record<string, unknown>, disconnectable = true) => ({
  id: 'anthropic',
  disconnectable,
  status: { logged_in: true, ...status },
})
const anthropicKey = { ANTHROPIC_API_KEY: { is_set: true, category: 'provider', provider: 'anthropic', redacted_value: 'sk-a...9f2c' } }

describe('a service, and how it’s disconnected', () => {
  it('an Anthropic key goes as a key, though Hermes lists it as signed in', async () => {
    hermes({ oauth: [anthropic({ source: 'env_var' }, false)], env: anthropicKey })
    const { services } = await readModels(null)
    expect(services.find((s) => s.slug === 'anthropic')).toMatchObject({
      detail: 'Key ending in 9f2c',
      remove: { kind: 'key', env: 'ANTHROPIC_API_KEY' },
    })
  })

  it('a key Murmur didn’t save, outside Hermes’s keys, has nothing to disconnect', async () => {
    hermes({ oauth: [anthropic({ source: 'env_var' }, false)] })
    const { services } = await readModels(null)
    const service = services.find((s) => s.slug === 'anthropic')
    expect(service).toMatchObject({ detail: 'Connected' })
    expect(service?.remove).toBeUndefined()
  })

  it('a sign-in goes as a sign-in', async () => {
    hermes({ oauth: [{ id: 'nous', disconnectable: true, status: { logged_in: true, source: 'nous_portal' } }] })
    const { services } = await readModels(null)
    expect(services.find((s) => s.slug === 'nous')).toMatchObject({ detail: 'Signed in', remove: { kind: 'oauth', id: 'nous' } })
  })

  it('a sign-in another app owns stays that app’s to end', async () => {
    hermes({ oauth: [anthropic({ source: 'claude_code_cli' }, false)] })
    const { services } = await readModels(null)
    const service = services.find((s) => s.slug === 'anthropic')
    expect(service).toMatchObject({ detail: 'Signed in' })
    expect(service?.remove).toBeUndefined()
  })

  it('removes the key, and says so in Murmur’s words when Hermes won’t', async () => {
    hermes({ oauth: [anthropic({ source: 'env_var' }, false)], env: anthropicKey })
    const service = (await readModels(null)).services.find((s) => s.slug === 'anthropic')!
    await disconnect(null, { ...service, current: false })
    expect(del).toHaveBeenCalledWith('/api/env', { key: 'ANTHROPIC_API_KEY' }, expect.anything())

    del.mockRejectedValueOnce(new Error('Anthropic Account cannot be disconnected automatically. Remove the API key from Settings → Keys instead.'))
    await expect(disconnect(null, { ...service, current: false })).rejects.toThrow('Couldn’t disconnect Anthropic. Try again.')
  })
})
