// Agents are Hermes profiles (src/state/agents.ts, src/hermes/compat.ts).
// Murmur's own createAgent, updateAgent, fetchAgentChats and deleteAgent run
// here against Hermes, and the fields they rely on are checked on the wire.

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest'
import { startGateway, stopGateway } from '@/hermes/gateway'
import { listProfiles } from '@/hermes/compat'
import { composeSoul, createAgent, deleteAgent, fetchAgentChats, fetchSoul, placeLastChats, readSoul, sourceLabel, toAgent, updateAgent, type Profile } from '@/state/agents'
import { updateChat } from '@/state/chats'
import { GATEWAY, api, connect, fixed, newChat, removeAgent, sleep, turn, type Socket } from './client'

let socket: Socket
let id: string
const name = `Contract Scout ${Date.now().toString(36)}`

const profile = async (agent: string) => (await listProfiles<Profile>({ include_sessions: true })).find((p) => p.name === agent)!

/** What the Hermes Agent dashboard's Chat page runs each time it's opened (hermes_cli/web_server_chat.py), left after a few seconds. */
const DASHBOARD_CHAT = `
import os, pty, select, signal, sys, time
from hermes_cli.web_server_chat import _resolve_chat_argv
argv, cwd, env = _resolve_chat_argv(profile=sys.argv[1])
pid, fd = pty.fork()
if pid == 0:
    os.chdir(cwd or '/opt/hermes')
    os.execvpe(argv[0], argv, env)
end = time.time() + 10
while time.time() < end:
    if select.select([fd], [], [], 0.5)[0]:
        try:
            os.read(fd, 65536)
        except OSError:
            break
os.kill(pid, signal.SIGTERM)
`
const openDashboardChat = (agent: string) =>
  promisify(execFile)('docker', ['exec', '-u', 'hermes', '-w', '/opt/hermes', inject('hermes').container, 'python', '-c', DASHBOARD_CHAT, agent])

beforeAll(async () => {
  startGateway()
  socket = await connect()
})
afterAll(async () => {
  if (id) await removeAgent(id)
  socket?.close()
  stopGateway()
})

describe('an agent', () => {
  it('is made by Murmur with its look, role and soul', async () => {
    const soul = composeSoul(name, 'Finds things', 'warm')
    id = await createAgent({ name, hue: 210, role: 'Finds things', soul, template: 'scout' })
    expect(id).toMatch(/^contract-scout-/)

    const agent = toAgent(await profile(id))
    expect(agent).toMatchObject({ id, name, hue: 210, role: 'Finds things', isDefault: false, template: 'scout', model: 'murmur-fake-small' })
    expect(readSoul(await fetchSoul(id))).toEqual({ personality: 'warm', custom: '' })
  })

  it('shares the main agent’s model, so it can talk straight away', async () => {
    const { runtime } = await newChat(socket, id)
    expect((await turn(socket, runtime, 'Hello [[say: Ready]]', id)).payload?.text).toBe('Ready')
  })

  it('is edited without losing what Hermes Desktop keeps', async () => {
    const before = await profile(id)
    // Something Hermes Desktop's Bot Mode wrote, which Murmur must keep.
    await socket.request('profiles.configure', { name: id, ui_meta: { 'hermes-bots': { ...(before.ui_meta?.['hermes-bots'] as object), avatar: 'desktop' } } })
    await updateAgent(toAgent(await profile(id)), { name: `${name} II`, hue: 30, role: 'Finds more' })

    const after = await profile(id)
    expect(toAgent(after)).toMatchObject({ name: `${name} II`, hue: 30, role: 'Finds more', template: 'scout' })
    expect(after.ui_meta?.['hermes-bots']).toMatchObject({ avatar: 'desktop', imageKind: 'shape' })
  })

  it('shows its newest chat on Home, and lists its chats', async () => {
    const { runtime, stored } = await newChat(socket, id)
    await turn(socket, runtime, 'Plan the trip [[say: Packed]]', id)
    await sleep(500)

    const row = await profile(id)
    expect(row.last_session).toMatchObject({ id: stored, preview: 'Packed', started_at: expect.any(Number), last_active: expect.any(Number), message_count: 2 })
    expect(row).toHaveProperty('canonical_session')
    expect(toAgent(row).lastChat).toMatchObject({ id: stored, at: expect.any(Number) })

    // The chat list previews how a chat began; Home, what was said last.
    const chats = await fetchAgentChats(id)
    // (Kept as Murmur's own: from a desktop app, or a gateway Hermes's local chat. Neither says "via" anything.)
    expect(chats[0]).toMatchObject({ id: stored, preview: 'Plan the trip [[say: Packed]]', messageCount: 2, source: GATEWAY ? 'local' : 'desktop' })
    expect(sourceLabel(chats[0].source)).toBeUndefined()
  })

  it('shows a reply that came in after you looked as new on Home', async () => {
    const { runtime, stored } = await newChat(socket, id)
    const looked = Date.now()
    // About five seconds of reply after the turn begins.
    await turn(socket, runtime, 'Take your time [[slow: 400]] [[say: one two three four five six seven eight nine ten eleven twelve]]', id)
    await sleep(500)

    const { lastChat } = toAgent(await profile(id))
    expect(lastChat).toMatchObject({ id: stored })
    // It moved when the reply landed, well after the look (Murmur's unread mark gives a look two seconds' slack, src/state/seen.ts).
    expect(lastChat!.at).toBeGreaterThan(looked + 3000)
  })

  it('keeps its chats in the list however often a routine of its runs', async () => {
    const { runtime, stored } = await newChat(socket, id)
    await turn(socket, runtime, 'Any post? [[say: None]]', id)
    const job = await api.post(`/api/cron/jobs?profile=${id}`, { name: 'Inbox watch', prompt: 'Check [[say: Nothing new]]', schedule: 'every 1h', deliver: 'local' })
    await api.post(`/api/cron/jobs/${job.id}/trigger?profile=${id}`)
    // Hermes turns a run away while the one before is still going (409): then once it's done.
    for (const until = Date.now() + 60_000; ; await sleep(1000)) {
      const again = await api.call('POST', `/api/cron/jobs/${job.id}/trigger?profile=${id}`)
      if (again.status !== 409 || Date.now() > until) {
        if (again.status < 200 || again.status > 299) throw new Error(`The second run: ${again.status} ${JSON.stringify(again.body)}`)
        break
      }
    }

    // Both are over before the next test, whose chat has to be the newest. (A run Hermes turned away is listed too.)
    const over = async () => (await api.get<{ runs: { end_reason: string | null }[] }>(`/api/cron/jobs/${job.id}/runs?profile=${id}&limit=50`)).runs.filter((r) => r.end_reason === 'cron_complete').length
    await expect.poll(over, { timeout: 60_000, interval: 500 }).toBe(2)

    // Both runs are newer than the chat, and the list has room for one row.
    expect((await fetchAgentChats(id, 1)).map((c) => c.id)).toEqual([stored])
    await api.delete(`/api/cron/jobs/${job.id}?profile=${id}`)
  })

  it('shows the newest chat something was said in on Home, past one opened and left empty', async () => {
    const { runtime, stored } = await newChat(socket, id)
    await turn(socket, runtime, 'Book a table [[say: Booked]]', id)
    await sleep(1100)
    await openDashboardChat(id)

    const row = await profile(id)
    // Hermes names the chat it left as the newest.
    expect(row.last_session, fixed('The newest chat')).toMatchObject({ message_count: 0 })
    const blank = row.last_session!.id
    expect(blank).not.toBe(stored)
    const [placed] = await placeLastChats([row])
    expect(toAgent(placed).lastChat).toMatchObject({ id: stored })
    expect((await fetchAgentChats(id)).some((c) => c.id === blank)).toBe(false)
  })

  it('leaves a chat that is pinned and archived out of the list', async () => {
    const { runtime, stored } = await newChat(socket, id)
    await turn(socket, runtime, 'Keep this [[say: Kept]]', id)
    // Hermes Desktop archives a chat without unpinning it, and Hermes lists every pin.
    await updateChat(stored, id, { pinned: true })
    await updateChat(stored, id, { archived: true })
    const { sessions } = await api.get(`/api/sessions?profile=${id}&limit=60&order=recent`)
    expect(sessions.find((s: { id: string }) => s.id === stored)).toMatchObject({ pinned: true, archived: true })

    expect((await fetchAgentChats(id)).some((c) => c.id === stored)).toBe(false)
  })

  it('is listed over REST too, with the model it thinks with', async () => {
    const { profiles } = await api.get('/api/profiles')
    expect(profiles.find((p: { name: string }) => p.name === id)).toMatchObject({ is_default: false, description: 'Finds more', model: expect.any(String) })
  })

  it('is removed with its chats and nobody else’s, and the main agent can’t be', async () => {
    const { runtime } = await newChat(socket)
    await turn(socket, runtime, 'Wait here [[say: Waiting]]')
    await deleteAgent(toAgent(await profile(id)))
    expect((await listProfiles()).map((p) => p.name)).not.toContain(id)
    id = ''
    // Nothing of it is left open in Hermes: refreshing every chat's apps (connecting one) still works.
    expect(await socket.request('reload.mcp', { confirm: true })).toMatchObject({ status: 'reloaded' })
    const { sessions } = await socket.request<{ sessions: { id: string }[] }>('session.active_list')
    expect(sessions.map((s) => s.id)).toContain(runtime)
    expect((await api.call('DELETE', '/api/profiles/default')).status).toBeGreaterThanOrEqual(400)
  })
})
