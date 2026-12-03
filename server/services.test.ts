import { beforeEach, describe, expect, it } from 'vitest'
import { catchUp, shareOf, shareServer, type Send } from './services.ts'

// A Hermes with a few agents, each with its own keys and model servers, the way
// Hermes keeps them: what's done to one agent never reaches another by itself.

type Server = { id: string; name: string; base_url: string; model: string; models: string[]; keyEnv?: string }
/** `at` is where its model is, which Hermes keeps a copy of beside the model server's. */
type Agent = { env: Record<string, string>; servers: Server[]; provider: string; model: string; at?: string }

const PROVIDERS = ['OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY']
const fake: Server = { id: 'fake', name: 'Fake model', base_url: 'http://fake:4101/v1', model: 'small', models: ['small', 'large'] }

let agents: Record<string, Agent>
let reveals: string[]
/** How many more reads of a key Hermes allows (it allows few a minute). */
let allowed: number
let written: string[]

const agent = (over: Partial<Agent> = {}): Agent => ({ env: {}, servers: [], provider: '', model: '', ...over })
const keyOf = (a: Agent, s: Server) => (s.keyEnv ? a.env[s.keyEnv] : undefined)
const ok = <T>(body: T) => ({ status: 200, body })
const no = (status: number, detail: string) => ({ status, body: { detail } })

const send = (async (method: string, raw: string, body?: unknown) => {
  const url = new URL(raw, 'http://hermes')
  const who = url.searchParams.get('profile') ?? 'default'
  const a = agents[who]
  const b = (body ?? {}) as Record<string, unknown>
  const at = `${method} ${url.pathname}`
  if (at === 'GET /api/profiles')
    return ok({ profiles: Object.entries(agents).map(([name, x]) => ({ name, is_default: name === 'default', provider: x.provider, model: x.model })) })
  if (!a) return no(404, 'No such profile')
  if (at === 'GET /api/env')
    return ok(Object.fromEntries([...PROVIDERS, ...Object.keys(a.env)].map((k) => [k, { is_set: k in a.env, category: PROVIDERS.includes(k) ? 'provider' : 'custom' }])))
  if (at === 'GET /api/providers/custom-endpoints')
    return ok({
      endpoints: a.servers.map((s) => ({
        ...s,
        has_api_key: !!keyOf(a, s),
        api_key_preview: keyOf(a, s) ? `\${${s.keyEnv}}` : null,
        is_current: a.provider === s.id,
      })),
    })
  if (at === 'POST /api/env/reveal') {
    if (allowed-- <= 0) return no(429, 'Too many reveal requests')
    reveals.push(b.key as string)
    const value = a.env[b.key as string]
    return value === undefined ? no(404, 'Not set') : ok({ key: b.key, value })
  }
  if (at === 'PUT /api/env') {
    written.push(`${who} ${b.key}`)
    a.env[b.key as string] = b.value as string
    return ok({ ok: true })
  }
  if (at === 'POST /api/providers/custom-endpoints') {
    const was = a.servers.find((s) => s.id === b.id)
    if (was && keyOf(a, was) && b.api_key === undefined && new URL(was.base_url).origin !== new URL(b.base_url as string).origin)
      return no(400, 'The saved API key is for another address')
    written.push(`${who} ${b.id}`)
    const keyEnv = `HERMES_PROVIDER_${String(b.id).toUpperCase()}_API_KEY`
    const key = b.api_key === undefined ? (was && keyOf(a, was)) : (b.api_key as string) || undefined
    if (key) a.env[keyEnv] = key
    else delete a.env[keyEnv]
    const saved: Server = { id: b.id as string, name: b.name as string, base_url: b.base_url as string, model: b.model as string, models: b.models as string[], keyEnv }
    a.servers = [...a.servers.filter((s) => s.id !== b.id), saved]
    if (b.make_default) Object.assign(a, { provider: saved.id, model: saved.model, at: saved.base_url })
    return ok({ ok: true, id: saved.id })
  }
  throw new Error(`${at} isn't faked`)
}) as Send

/** What an agent has, as a person would list it. */
const has = (who: string) => ({
  keys: Object.keys(agents[who].env).filter((k) => PROVIDERS.includes(k)),
  servers: agents[who].servers.map((s) => `${s.name} ${s.base_url}${keyOf(agents[who], s) ? ` (${keyOf(agents[who], s)})` : ''}`),
})

/** The main agent's server `id` moved, or given a key, as Settings does it. */
function onMain(id: string, change: Partial<Server> & { key?: string }) {
  const main = agents.default
  const s = main.servers.find((x) => x.id === id)!
  const { key, ...rest } = change
  Object.assign(s, rest)
  if (key !== undefined) {
    s.keyEnv = `HERMES_PROVIDER_${id.toUpperCase()}_API_KEY`
    main.env[s.keyEnv] = key
  }
}

beforeEach(() => {
  reveals = []
  written = []
  allowed = 5
  agents = {
    default: agent({ servers: [{ ...fake }], provider: 'fake', model: 'small', at: fake.base_url }),
    atlas: agent({ servers: [{ ...fake }], provider: 'fake', model: 'large', at: fake.base_url }),
    nova: agent(),
  }
})

describe('handing on a model server', () => {
  it('gives it to every other agent, with the key typed for it, without moving them onto it', async () => {
    agents.default.servers.push({ id: 'box', name: 'Ollama', base_url: 'http://box:11434/v1', model: 'qwen', models: ['qwen'] })
    onMain('box', { key: 'k-box' })
    expect(await shareServer(send, { server: 'box', apiKey: 'k-box' })).toEqual([])
    for (const who of ['atlas', 'nova']) expect(has(who).servers, who).toContain('Ollama http://box:11434/v1 (k-box)')
    expect(agents.atlas).toMatchObject({ provider: 'fake', model: 'large' })
    expect(reveals).toEqual([])
  })

  it('moves every copy, and an agent thinking with it keeps its model', async () => {
    onMain('fake', { base_url: 'http://moved:4101/v1' })
    expect(await shareServer(send, { server: 'fake', before: fake.base_url })).toEqual([])
    for (const who of ['atlas', 'nova']) expect(has(who).servers, who).toEqual(['Fake model http://moved:4101/v1'])
    expect(agents.atlas).toMatchObject({ provider: 'fake', model: 'large', at: 'http://moved:4101/v1' })
    expect(agents.nova.provider).toBe('')
  })

  it('finds a copy saved under another name by where it was', async () => {
    agents.atlas.servers = [{ ...fake, id: 'fake-2', name: 'My model' }]
    agents.atlas.provider = 'fake-2'
    onMain('fake', { base_url: 'http://moved:4101/v1' })
    await shareServer(send, { server: 'fake', before: fake.base_url })
    expect(agents.atlas.servers).toEqual([expect.objectContaining({ id: 'fake-2', name: 'Fake model', base_url: 'http://moved:4101/v1' })])
    expect(agents.atlas).toMatchObject({ provider: 'fake-2', model: 'large', at: 'http://moved:4101/v1' })
  })

  it('gives a copy without the key the main agent’s, read once for every agent', async () => {
    onMain('fake', { key: 'k-fake' })
    expect(await shareServer(send, { server: 'fake' })).toEqual([])
    for (const who of ['atlas', 'nova']) expect(has(who).servers, who).toEqual(['Fake model http://fake:4101/v1 (k-fake)'])
    expect(reveals).toEqual(['HERMES_PROVIDER_FAKE_API_KEY'])
  })

  it('leaves a copy’s own key at the same address alone', async () => {
    onMain('fake', { key: 'k-main' })
    agents.atlas.env.HERMES_PROVIDER_FAKE_API_KEY = 'k-atlas'
    agents.atlas.servers[0].keyEnv = 'HERMES_PROVIDER_FAKE_API_KEY'
    await shareServer(send, { server: 'fake' })
    expect(has('atlas').servers).toEqual(['Fake model http://fake:4101/v1 (k-atlas)'])
  })

  it('takes every copy’s key away when it’s taken from the main agent’s', async () => {
    for (const who of ['default', 'atlas']) {
      agents[who].env.HERMES_PROVIDER_FAKE_API_KEY = 'k-old'
      agents[who].servers[0].keyEnv = 'HERMES_PROVIDER_FAKE_API_KEY'
    }
    delete agents.default.env.HERMES_PROVIDER_FAKE_API_KEY
    await shareServer(send, { server: 'fake', apiKey: '' })
    expect(has('atlas').servers).toEqual(['Fake model http://fake:4101/v1'])
  })

  it('never saves a copy without the key it needs: that agent is behind instead', async () => {
    onMain('fake', { key: 'k-fake' })
    allowed = 0
    expect(await shareServer(send, { server: 'fake' })).toEqual(['atlas', 'nova'])
    expect(written).toEqual([])
  })

  it('hands on only a server the main agent has', async () => {
    await expect(shareServer(send, { server: 'elsewhere' })).rejects.toMatchObject({ status: 404 })
    expect(written).toEqual([])
  })
})

describe('catching up', () => {
  beforeEach(() => {
    agents.default.env.OPENROUTER_API_KEY = 'sk-or-1c65'
    agents.default.servers.push({ id: 'box', name: 'Ollama', base_url: 'http://box:11434/v1', model: 'qwen', models: ['qwen'] })
    onMain('box', { key: 'k-box' })
  })

  it('adds what an agent is missing of the main agent’s, keeping its own', async () => {
    agents.nova.env.ANTHROPIC_API_KEY = 'sk-ant-own'
    agents.nova.servers = [{ ...fake, base_url: 'http://mine:4101/v1', id: 'mine', name: 'Mine' }]
    expect(await catchUp(send, ['atlas', 'nova'])).toEqual([])
    expect(has('nova')).toEqual({
      keys: ['ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY'],
      servers: ['Mine http://mine:4101/v1', 'Fake model http://fake:4101/v1', 'Ollama http://box:11434/v1 (k-box)'],
    })
    expect(has('atlas').servers).toEqual(['Fake model http://fake:4101/v1', 'Ollama http://box:11434/v1 (k-box)'])
    // Each key read once, for both agents.
    expect(reveals.sort()).toEqual(['HERMES_PROVIDER_BOX_API_KEY', 'OPENROUTER_API_KEY'])
    expect(agents.atlas).toMatchObject({ provider: 'fake', model: 'large' })
  })

  it('leaves an agent behind with what it could be given, when a key can’t be read yet', async () => {
    allowed = 1
    expect(await catchUp(send, ['nova'])).toEqual(['nova'])
    expect(has('nova')).toEqual({ keys: ['OPENROUTER_API_KEY'], servers: ['Fake model http://fake:4101/v1'] })
    allowed = 5
    expect(await catchUp(send, ['nova'])).toEqual([])
    expect(has('nova').servers).toContain('Ollama http://box:11434/v1 (k-box)')
  })

  it('touches only the other agents there are', async () => {
    expect(await catchUp(send, ['default', 'nobody'])).toEqual([])
    expect(written).toEqual([])
  })
})

describe('what can be asked', () => {
  it('a model server the main agent has, or agents to catch up', () => {
    expect(shareOf({ server: 'box', before: 'http://box:11434/v1', apiKey: '' })).toEqual({ server: 'box', before: 'http://box:11434/v1', apiKey: '' })
    expect(shareOf({ agents: ['atlas', 'nova'] })).toEqual({ agents: ['atlas', 'nova'] })
  })

  it('and nothing else', () => {
    for (const body of [null, {}, { server: '' }, { server: 3 }, { server: 'box', apiKey: 3 }, { agents: 'atlas' }, { agents: ['../x'] }, { key: 'OPENROUTER_API_KEY' }])
      expect(shareOf(body), JSON.stringify(body)).toBeNull()
  })
})
