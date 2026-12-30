// What the agent page and settings read and write besides chats: config,
// tools, memory, apps, messaging, who may message an agent, insights and
// backups. Murmur's own readers run on the real answers where it has them.

import { QueryClient } from '@tanstack/react-query'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startGateway, stopGateway } from '@/hermes/gateway'
import { accessFrom } from '@/state/access'
import { addApp, connectApp, connectOnUmbrel, removeServer, tokenError, useConnections } from '@/state/apps'
import { CATALOG } from '@/state/apps-catalog'
import { importAgent } from '@/state/backups'
import { chatUsageOf, slicesOf, summarizeWeek } from '@/state/insights'
import { look, statusOf } from '@/state/messengers'
import { disconnectTelegram } from '@/state/telegram'
import { ensureAgentTimezone, readTimezone } from '@/state/timezone'
import { hideDesktopToolsets } from '@/state/toolsets'
import { disconnectWhatsApp, readMode } from '@/state/whatsapp'
import { isSetUp, type Messenger } from '../../shared/messengers.ts'
import { HIDDEN_TOOLSETS } from '../../shared/toolsets.ts'
import { agentName, api, connect, MODEL, newChat, q, removeAgent, turn, type Socket } from './client'

let socket: Socket
const agent = agentName('settings')
const p = q(agent)

beforeAll(async () => {
  startGateway()
  socket = await connect()
  await socket.request('profiles.create', { name: agent, share_auth: true }, 120_000)
})
afterAll(async () => {
  await removeAgent(agent)
  socket?.close()
  stopGateway()
})

const config = () => api.get(`/api/config?${p}&include_defaults=false`)

describe('config', () => {
  it('saves a timezone for a new agent, and reads it back', async () => {
    expect(await readTimezone(agent)).toBe('')
    const zone = await ensureAgentTimezone(agent, { restart: false })
    expect(zone).toEqual(expect.any(String))
    expect(await readTimezone(agent)).toBe(zone)
  })

  it('merges a PUT into what’s there, rather than replacing it', async () => {
    await api.put(`/api/config?${p}`, { config: { display: { in_app_tips: false } } })
    await api.put(`/api/config?${p}`, { config: { display: { message_reactions: true } } })
    expect((await config()).display).toMatchObject({ in_app_tips: false, message_reactions: true })
    expect((await config()).timezone).toEqual(expect.any(String))
  })

  it('takes the desktop-only toolsets off an agent', async () => {
    await hideDesktopToolsets(agent)
    expect((await config()).agent.disabled_toolsets).toEqual(expect.arrayContaining(HIDDEN_TOOLSETS))
    const toolsets = await api.get(`/api/tools/toolsets?${p}`)
    for (const name of HIDDEN_TOOLSETS) expect(toolsets.find((t: { name: string }) => t.name === name)?.enabled ?? false, name).toBe(false)
    expect(toolsets[0]).toMatchObject({ name: expect.any(String), enabled: expect.any(Boolean) })
  })

  it('lists picture makers, and the defaults Murmur reads', async () => {
    const image = await api.get('/api/tools/toolsets/image_gen/config')
    expect(image.providers[0]).toMatchObject({ name: expect.any(String), is_active: expect.any(Boolean), status: expect.any(String) })
    expect((await api.get('/api/config/defaults')).tools).toHaveProperty('tool_search')
  })

  it('lists commands for the composer', async () => {
    const catalog = await socket.request('commands.catalog', { profile: agent })
    expect(catalog.pairs).toContainEqual(['/new', expect.any(String)])
  })
})

describe('memory', () => {
  it('shows what the agent saved, and edits and forgets it by position', async () => {
    const { runtime } = await newChat(socket, agent)
    await turn(socket, runtime, 'Remember [[tool: memory {"action":"add","target":"user","content":"Prefers tea over coffee"}]]', agent)
    await turn(socket, runtime, 'And [[tool: memory {"action":"add","target":"memory","content":"Lives near the sea"}]]', agent)

    const { memory } = await api.get(`/api/learning/graph?${p}`)
    expect(memory).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: 'profile', body: 'Prefers tea over coffee' }),
      expect.objectContaining({ source: 'memory', body: 'Lives near the sea' }),
    ]))
    // Murmur's ids: memory:<source>:<index in this list>.
    const index = memory.findIndex((m: { body: string }) => m.body === 'Lives near the sea')
    const id = `memory:memory:${index}`
    expect((await api.get(`/api/learning/node?${p}&id=${encodeURIComponent(id)}`)).content).toContain('Lives near the sea')

    await api.put('/api/learning/node', { id, content: 'Lives by the sea in Lisbon', profile: agent })
    expect((await api.get(`/api/learning/graph?${p}`)).memory.map((m: { body: string }) => m.body)).toContain('Lives by the sea in Lisbon')

    const again = (await api.get(`/api/learning/graph?${p}`)).memory.findIndex((m: { body: string }) => m.body === 'Lives by the sea in Lisbon')
    await api.delete('/api/learning/node', { id: `memory:memory:${again}`, profile: agent })
    expect((await api.get(`/api/learning/graph?${p}`)).memory.map((m: { body: string }) => m.body)).not.toContain('Lives by the sea in Lisbon')

    await api.post(`/api/memory/reset?${p}`, { target: 'all' })
    expect((await api.get(`/api/learning/graph?${p}`)).memory).toEqual([])
  })
})

describe('apps', () => {
  const app = (name: string) => CATALOG.find((a) => a.name === name)!
  // n8n off this Umbrel, at an address where nothing answers.
  const n8nAt = { N8N_MCP_SERVER_URL: 'http://host.docker.internal:9/mcp-server/http' }

  it.each([
    ['aws-knowledge', {}, { url: 'https://knowledge-mcp.global.api.aws', enabled: true, tools: { exclude: ['aws___retrieve_skill'] } }],
    ['n8n-official', n8nAt, { url: n8nAt.N8N_MCP_SERVER_URL, auth: 'oauth', enabled: true }],
  ])('adds %s from Murmur’s catalog', async (name, env, expected) => {
    expect(await addApp(agent, app(name), env)).toBe(true)
    expect((await config()).mcp_servers[name]).toEqual(expected)
    expect((await api.get(`/api/mcp/servers?${p}`)).servers.find((s: { name: string }) => s.name === name)).toMatchObject({ url: expected.url, enabled: true })
    // Adding it again leaves it as it is.
    expect(await addApp(agent, app(name), env)).toBe(false)
    await removeServer(agent, name)
  })

  it('connects n8n elsewhere at its address, and takes it away again when its sign-in can’t start', async () => {
    await connectApp(new QueryClient(), agent, app('n8n-official'), { name: 'n8n', env: n8nAt, added: false })
    expect(useConnections.getState()[`${agent}\nn8n-official`]).toMatchObject({ phase: 'failed', message: expect.any(String) })
    expect((await api.get(`/api/mcp/servers?${p}`)).servers.map((s: { name: string }) => s.name)).not.toContain('n8n-official')
  })

  it('adds a server by address, switches it off and on, and removes it', async () => {
    const name = 'contract-tools'
    await api.post(`/api/mcp/servers?${p}`, { name, url: 'http://host.docker.internal:9/mcp', auth: 'header', bearer_token: 'contract-token', profile: agent })
    const listed = (await api.get(`/api/mcp/servers?${p}`)).servers.find((s: { name: string }) => s.name === name)
    expect(listed).toMatchObject({ name, url: 'http://host.docker.internal:9/mcp', enabled: true })
    expect((await api.call('POST', `/api/mcp/servers?${p}`, { name, url: 'http://host.docker.internal:9/mcp', auth: 'header', bearer_token: 'x', profile: agent })).status).toBe(409)

    const probe = await api.post(`/api/mcp/servers/${name}/test?${p}`)
    expect(probe).toMatchObject({ ok: false, error: expect.any(String) })

    await api.put(`/api/mcp/servers/${name}/enabled?${p}`, { enabled: false, profile: agent })
    expect((await api.get(`/api/mcp/servers?${p}`)).servers.find((s: { name: string }) => s.name === name).enabled).toBe(false)
    await api.delete(`/api/mcp/servers/${name}?${p}`)
    expect((await api.get(`/api/mcp/servers?${p}`)).servers.map((s: { name: string }) => s.name)).not.toContain(name)
    expect(await socket.request('reload.mcp', { confirm: true })).toBeDefined()
  })
})

describe('an app connected with a token', () => {
  const servers = async () => (await api.get(`/api/mcp/servers?${p}`)).servers.map((s: { name: string }) => s.name)

  // Murmur explains a failed check from Hermes's words for it (src/state/apps.ts tokenError).
  it.each([
    ['unauthorized', 'didn’t accept that token'],
    ['missing', 'Turn on Instance-level MCP'],
  ])('explains an app that answers %s', async (kind, explained) => {
    const name = `contract-${kind}`
    const url = `${MODEL.forHermes.replace(/\/v1$/, '')}/mcp/${kind}`
    await api.post(`/api/mcp/servers?${p}`, { name, url, auth: 'header', bearer_token: 'contract-token', profile: agent })
    const probe = await api.post(`/api/mcp/servers/${name}/test?${p}`)
    expect(probe.ok).toBe(false)
    expect(tokenError('n8n', probe.error)).toContain(explained)
    await api.delete(`/api/mcp/servers/${name}?${p}`)
  })

  it('connects n8n on this Umbrel, and takes it away again when n8n isn’t there', async () => {
    const n8n = CATALOG.find((e) => e.name === 'n8n-official')!
    expect(n8n).toBeDefined()

    await connectOnUmbrel(new QueryClient(), agent, n8n, 'n8n', 'Bearer contract-token')
    expect(useConnections.getState()[`${agent}\nn8n-official`]).toMatchObject({ phase: 'failed', message: expect.stringContaining('Couldn’t find n8n on this Umbrel') })
    expect(await servers()).not.toContain('n8n-official')
  })
})

describe('messaging', () => {
  const doing = async (on: Messenger) => statusOf(await look(agent, on), on)

  it('says how an agent is doing in each messenger, asked about it alone', async () => {
    for (const on of ['telegram', 'whatsapp', 'matrix'] as const) expect(await doing(on), on).toEqual({ state: 'off' })
    await expect(look('nobody-by-this-name', 'telegram')).rejects.toMatchObject({ status: 404 })
  })

  it('knows a bot is saved, then connected, then gone', async () => {
    const base_url = MODEL.forHermes.replace(/\/v1$/, '/telegram/bot')
    await api.put(`/api/config?${p}`, { config: { platforms: { telegram: { extra: { base_url, base_file_url: base_url } } } }, profile: agent })
    // What Hermes saves once someone has tapped Start in Telegram.
    const env = { TELEGRAM_BOT_TOKEN: `4242424242:${'contract'.repeat(4)}bot`, TELEGRAM_ALLOWED_USERS: '1' }
    await api.put(`/api/messaging/platforms/telegram?${p}`, { enabled: true, env, profile: agent })
    expect(isSetUp(await look(agent, 'telegram'))).toBe(true)
    await expect.poll(() => doing('telegram'), { timeout: 60_000, interval: 500 }).toEqual({ state: 'connected' })
    await disconnectTelegram(agent)
    expect(await doing('telegram')).toEqual({ state: 'off' })
  })

  it('knows WhatsApp is set up on an agent that isn’t the main one, and who can reach it', async () => {
    // What linking a phone saves (linking one takes a phone).
    await api.put(`/api/messaging/platforms/whatsapp?${p}`, { enabled: true, env: { WHATSAPP_ENABLED: 'true', WHATSAPP_MODE: 'bot' }, profile: agent })
    expect(isSetUp(await look(agent, 'whatsapp'))).toBe(true)
    expect(await readMode(agent)).toBe('bot')
    await disconnectWhatsApp(agent)
    expect(await doing('whatsapp')).toEqual({ state: 'off' })
  })

  it('lists who may message the agent', async () => {
    const raw = await api.get(`/api/pairing?${p}`)
    expect(raw).toMatchObject({ pending: [], approved: [] })
    expect(accessFrom(agent, raw)).toEqual({ pending: [], allowed: [] })
  })
})

describe('insights', () => {
  it('sums the week from Hermes’s analytics', async () => {
    const { runtime } = await newChat(socket, agent)
    await turn(socket, runtime, 'Count me [[say: Counted]]', agent)
    const raw = await api.get(`/api/analytics/usage?days=31&${p}`)
    expect(raw.daily[0]).toMatchObject({ day: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), sessions: expect.any(Number), estimated_cost: expect.any(Number) })
    // Hermes keys days in its own timezone; read the week as of the day it reported.
    const week = summarizeWeek(raw, new Date(`${raw.daily.at(-1).day}T12:00`))
    expect(week?.chats).toBeGreaterThan(0)
  })

  it('reads what a chat has cost and what fills its context', async () => {
    const { runtime, stored } = await newChat(socket, agent)
    await turn(socket, runtime, 'Hi [[say: Hi]]', agent)
    const usage = await socket.request('session.usage', { session_id: runtime }, 15_000)
    const row = await api.get(`/api/sessions/${stored}?${p}`)
    expect(chatUsageOf(usage, row)).toMatchObject({ included: false })

    const { categories } = await socket.request('session.context_breakdown', { session_id: runtime })
    const slices = slicesOf(categories)
    expect(slices.map((s) => s.id)).toEqual(expect.arrayContaining(['chat', 'instructions', 'tools']))
  })

  it('keeps what a chat has read and written on its stored row after every reply, with no price for a model of your own', async () => {
    const { runtime, stored } = await newChat(socket, agent)
    await turn(socket, runtime, 'Hi [[tokens: 3000]] [[say: Hi]]', agent)
    const first = await api.get(`/api/sessions/${stored}?${p}`)
    // The fake model counts every answer as 4.
    expect(first).toMatchObject({ input_tokens: 3000, output_tokens: 4, cache_read_tokens: 0, cache_write_tokens: 0, reasoning_tokens: 0, api_call_count: 1, cost_status: 'unknown' })
    expect(chatUsageOf(null, first)).toEqual({ cost: undefined, included: false, work: { read: 3000, written: 4 } })

    await turn(socket, runtime, 'Again [[tokens: 5000]] [[say: Sure]]', agent)
    const second = await api.get(`/api/sessions/${stored}?${p}`)
    expect(chatUsageOf(null, second).work).toEqual({ read: 8000, written: 8 })
    // The live count agrees: its `prompt` is everything the model was sent, cached or not.
    const usage = await socket.request('session.usage', { session_id: runtime }, 15_000)
    expect(usage).toMatchObject({ prompt: 8000, completion: 8, total: 8008 })
    expect(chatUsageOf(usage, null).work).toEqual({ read: 8000, written: 8 })
  })
})

describe('backups', () => {
  it('exports an agent as an archive and brings it back as a new one', async () => {
    // Nothing in this look is in the card vault.contract.ts fills: on Hermes's own image, every export after that
    // fill loses the card's values, "12" in a hue of 120 included (hermes-agent#149596, watched there).
    const look = { name: 'Settings', hue: 278, role: 'Tests' }
    const { archive } = await api.post(`/api/profiles/${agent}/export`, { extra_files: { 'murmur.json': JSON.stringify(look) } })
    expect(archive).toMatch(/\.tar\.gz$/)
    const download = await fetch(`/hermes/api/fs/download?${new URLSearchParams({ path: archive })}`)
    expect(download.ok).toBe(true)
    const file = new File([await download.arrayBuffer()], `${agent}-agent-2026-10-19.tar.gz`)

    const id = await importAgent(file, [], null)
    try {
      const { profiles } = await socket.request('profiles.list', {})
      expect(profiles.find((x: { name: string }) => x.name === id)?.ui_meta).toMatchObject({ murmur: { hue: look.hue } })
    } finally {
      await removeAgent(id)
    }
  })
})
