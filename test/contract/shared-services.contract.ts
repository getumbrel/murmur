// Services every agent shares (src/state/shared-services.ts): what's connected
// in Settings › Models is the server's, so an agent made before it, or after
// it, or in another app, can think with it too, and disconnecting takes it
// from every agent. Hermes keeps keys and model servers per agent, and copies
// them into an agent only when it's made, so each of these failed before.

import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest'
import { startGateway, stopGateway } from '@/hermes/gateway'
import { createAgent } from '@/state/agents'
import { connectApiKey, connectServer, disconnect, findServer, readModels, setMainModel, updateServer } from '@/state/models'
import { shareServicesWith } from '@/state/shared-services'
import { MODEL_KEY, MODELS } from './fake-model'
import { agentName, api, connect, modelRequests, newChat, q, removeAgent, turn, type Socket } from './client'

const forHermes = inject('model').forHermes
// The fake model again, at other addresses: a second server, which wants a key, and a third.
const keyed = forHermes.replace(/\/v1$/, '/keyed/v1')
const second = forHermes.replace(/\/v1$/, '/second/v1')
const ANTHROPIC = 'ANTHROPIC_API_KEY'

type Endpoint = { id: string; name: string; base_url: string; has_api_key: boolean; is_current: boolean }
const serversOf = async (agent: string) => (await api.get(`/api/providers/custom-endpoints?${q(agent)}`)).endpoints as Endpoint[]
const optionsOf = (agent: string) => api.get(`/api/model/options?${q(agent)}`)
const profileOf = async (agent: string) => (await api.get('/api/profiles')).profiles.find((p: { name: string }) => p.name === agent)

let socket: Socket
let atlas: string
const made: string[] = []

beforeAll(async () => {
  startGateway()
  socket = await connect()
  // An agent that's been around since before any of this was connected.
  atlas = await createAgent({ name: agentName('atlas'), hue: 30, role: 'Plans trips' })
  made.push(atlas)
})

afterAll(async () => {
  for (const e of await serversOf('default')) if (e.base_url !== forHermes) await api.call('DELETE', `/api/providers/custom-endpoints/${e.id}`)
  await api.call('DELETE', '/api/env', { key: ANTHROPIC })
  // Leave the main agent on the model the other files expect.
  await setMainModel(null, (await serversOf('default')).find((e) => e.base_url === forHermes)!.id, MODELS[0])
  for (const agent of made) await removeAgent(agent)
  socket?.close()
  stopGateway()
})

describe('a key connected in Settings', () => {
  it('is every agent’s, and an agent made before it can think with it', async () => {
    // Before: Hermes lists it for every agent, but only the main agent could use it.
    await connectApiKey(null, 'anthropic', 'sk-ant-api03-murmur-contract-shared-7a1b')
    expect((await api.get(`/api/env?${q(atlas)}`))[ANTHROPIC]).toMatchObject({ is_set: true })
    expect(await socket.request('setup.runtime_check', { profile: atlas, provider: 'anthropic' }, 20_000)).toMatchObject({
      ok: true,
      source: `env:${ANTHROPIC}`,
    })
    // It went to the main agent's model; Atlas kept its own.
    expect(await optionsOf('default')).toMatchObject({ provider: 'anthropic' })
    expect(await optionsOf(atlas)).toMatchObject({ provider: expect.not.stringMatching(/^anthropic$/) })
  })

  it('is taken from every agent when it’s disconnected, and the main agent moves on', async () => {
    const service = (await readModels(null)).services.find((s) => s.slug === 'anthropic')!
    await disconnect(null, { ...service })
    for (const agent of ['default', atlas]) expect((await api.get(`/api/env?${q(agent)}`))[ANTHROPIC], agent).toMatchObject({ is_set: false })
    expect(await socket.request('setup.runtime_check', { profile: atlas, provider: 'anthropic' }, 20_000)).toMatchObject({ ok: false })
    expect(await socket.request('setup.runtime_check', { profile: 'default' }, 20_000)).toMatchObject({ ok: true })
  })
})

describe('a model server connected in Settings', () => {
  it('reaches an agent made before it, with its key, and that agent can think with it', async () => {
    const server = await findServer(null, keyed, MODEL_KEY)
    await connectServer(null, server, server.models[1])
    const copy = (await serversOf(atlas)).find((e) => e.base_url === keyed)
    expect(copy).toMatchObject({ has_api_key: true, is_current: false })
    expect((await optionsOf(atlas)).providers).toContainEqual(expect.objectContaining({ slug: copy!.id, models: expect.arrayContaining(MODELS), authenticated: true }))

    // Atlas picks it (its model sheet), and its next chat goes there, with the key.
    await setMainModel(null, copy!.id, MODELS[0], undefined, atlas)
    const { runtime } = await newChat(socket, atlas)
    await turn(socket, runtime, 'Hi [[say: from the second server]]', atlas)
    expect((await modelRequests()).at(-1)).toMatchObject({ path: '/keyed/v1/chat/completions', auth: `Bearer ${MODEL_KEY}` })
  })

  it('moves for every agent, and the one thinking with it keeps its model', async () => {
    const service = (await readModels(null)).services.find((s) => s.server?.baseUrl === keyed)!
    // To where it wants no key, named so it reads apart.
    await updateServer(null, { ...service, name: 'Moved' }, { address: second, apiKey: '' })
    const copy = (await serversOf(atlas)).find((e) => e.name === 'Moved')
    expect(copy).toMatchObject({ base_url: second, has_api_key: false, is_current: true })
    expect(await optionsOf(atlas)).toMatchObject({ provider: copy!.id, model: MODELS[0] })
    // And Atlas thinks with it there.
    const { runtime } = await newChat(socket, atlas)
    await turn(socket, runtime, 'Hi [[say: from where it moved]]', atlas)
    expect((await modelRequests()).at(-1)).toMatchObject({ path: '/second/v1/chat/completions' })
  })

  it('is taken from every agent when it’s disconnected, and an agent thinking with it moves to the main agent’s model', async () => {
    const service = (await readModels(null)).services.find((s) => s.name === 'Moved')!
    expect(service).toBeDefined()
    await disconnect(null, service)
    for (const agent of ['default', atlas]) expect((await serversOf(agent)).map((e) => e.name), agent).not.toContain('Moved')
    const main = await optionsOf('default')
    expect(await optionsOf(atlas)).toMatchObject({ provider: main.provider, model: main.model })
    expect(await socket.request('setup.runtime_check', { profile: atlas }, 20_000)).toMatchObject({ ok: true })
  })
})

describe('an agent made later', () => {
  it('in Murmur, has every model server, not just the one its first model is on', async () => {
    const server = await findServer(null, keyed, MODEL_KEY)
    await connectServer(null, server, server.models[0])
    // Back on the first one: a new agent starts on it, and Hermes copies only that one in.
    await setMainModel(null, (await serversOf('default')).find((e) => e.base_url === forHermes)!.id, MODELS[0])
    const nova = await createAgent({ name: agentName('nova'), hue: 150, role: 'Writes' })
    made.push(nova)
    await expect.poll(async () => (await serversOf(nova)).map((e) => e.base_url), { timeout: 20_000 }).toEqual(
      expect.arrayContaining([forHermes, keyed]),
    )
    expect((await serversOf(nova)).find((e) => e.base_url === keyed)).toMatchObject({ has_api_key: true })
  })

  it('in another app, catches up with the main agent’s keys and model servers, keeping its own', async () => {
    await api.put('/api/env', { key: ANTHROPIC, value: 'sk-ant-api03-murmur-contract-shared-7a1b' })
    // Hermes's dashboard's own way: a profile with none of the main agent's keys.
    const elsewhere = agentName('elsewhere')
    await api.post('/api/profiles', { name: elsewhere })
    made.push(elsewhere)
    expect(await profileOf(elsewhere)).toBeDefined()
    // (Whatever of the main agent's it was given when it was made, it doesn't have this key.)
    await api.call('DELETE', `/api/env?${q(elsewhere)}`, { key: ANTHROPIC })
    await api.put(`/api/env?${q(elsewhere)}`, { key: 'OPENROUTER_API_KEY', value: 'sk-or-v1-its-own-key-3d4e' })
    expect((await api.get(`/api/env?${q(elsewhere)}`))[ANTHROPIC]).toMatchObject({ is_set: false })

    await shareServicesWith(elsewhere)
    const env = await api.get(`/api/env?${q(elsewhere)}`)
    expect(env[ANTHROPIC]).toMatchObject({ is_set: true })
    expect(env.OPENROUTER_API_KEY).toMatchObject({ is_set: true, redacted_value: expect.stringContaining('3d4e') })
    expect((await serversOf(elsewhere)).find((e) => e.base_url === keyed)).toMatchObject({ has_api_key: true })
    expect(await socket.request('setup.runtime_check', { profile: elsewhere, provider: 'anthropic' }, 20_000)).toMatchObject({ ok: true })
  })
})
