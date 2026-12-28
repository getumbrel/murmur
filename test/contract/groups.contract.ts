// Groups are Hermes's hosted rooms (src/state/groups.ts): made with members,
// talked to, read back as a log, renamed and disbanded.

import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest'
import { olderThan } from '../../shared/native-app.ts'
import { withFileNames, wordsOf, type RoomEvent } from '@shared/groups.ts'
import { readBrowserApproval } from '@shared/browser-approval.ts'
import { ASKS_SINCE, keeping, readRoutineApproval } from '@shared/routine-approval.ts'
import { madeIn } from '@shared/routines.ts'
import { readWriteApproval } from '@shared/write-approval.ts'
import { startGateway, stopGateway } from '@/hermes/gateway'
import { setHermesVersions } from '@/hermes/instance'
import { GROUP_LIMITS, leavesNamesOut, UNNAMED_SINCE, uploadToGroup } from '@/state/group-files'
import { turnsIn } from '@/state/group-steps'
import { GATEWAY, UMBREL_IMAGE, agentName, api, connect, fixed, modelRequests, q, removeAgent, sleep, type Socket } from './client'
import { toolsTag } from './fake-model'

let socket: Socket
const member = agentName('member')
const room = `murmur-contract-${Date.now().toString(36)}`

async function log(since = 0, of = room) {
  return socket.request<{ events: RoomEvent[]; latest_seq: number; has_more: boolean }>('groups.log', { room_id: of, since_seq: since, limit: 500 })
}

/** The room's log once `done` finds what it waits for. */
async function logUntil(of: string, done: (events: RoomEvent[]) => boolean) {
  let events: RoomEvent[] = []
  for (let i = 0; i < 60 && !done(events); i++) {
    await sleep(1000)
    events = (await log(0, of)).events
  }
  return events
}

type Waiting = { request_id: string; task_id: string; member_id: string; execution_generation: number; session_id: string; approval: Record<string, unknown> }

/** What an agent in the room waits for your OK on. */
async function waiting(): Promise<Waiting> {
  for (let i = 0; i < 60; i++) {
    await sleep(500)
    const [first] = (await socket.request('groups.state', { room_id: room })).driver_status.pending_actions
    if (first) return first
  }
  throw new Error('No agent in the room asked for an OK')
}

/** What Hermes asks before an agent in the room does something. It's turned down, and the turn left to end. */
async function askedBefore(call: { name: string; args: Record<string, unknown> }) {
  await socket.request('groups.send', { room_id: room, event_id: `contract-${call.name}`, payload: { text: `@hermes go ${toolsTag([call])}`, thread_id: 'main' } })
  const { approval, member_id, task_id, execution_generation, request_id } = await waiting()
  const settled = (events: RoomEvent[]) => events.filter((e) => e.kind === 'turn.settled').length
  const before = settled((await log()).events)
  await socket.request('groups.approve', { room_id: room, member_id, task_id, execution_generation, request_id, choice: 'deny' })
  await logUntil(room, (events) => settled(events) > before)
  return approval
}

beforeAll(async () => {
  socket = await connect()
  await socket.request('profiles.create', { name: member, share_auth: true }, 120_000)
})
afterAll(async () => {
  await removeAgent(member)
  socket?.close()
})

describe('a group', () => {
  it('runs the room driver', async () => {
    expect(await socket.request('groups.capabilities', {})).toMatchObject({ driver: true })
  })

  it('is made with the members Murmur names', async () => {
    const created = await socket.request('groups.create', {
      room_id: room,
      name: 'Hermes & Member',
      members: [
        { member_id: 'default', profile: 'default', handle: 'hermes', display_name: 'Hermes' },
        { member_id: member, profile: member, handle: member, display_name: 'Member' },
      ],
    })
    expect(created.room).toMatchObject({ room_id: room, name: 'Hermes & Member' })
    const { rooms } = await socket.request('groups.list', { limit: 200 })
    expect(rooms.find((r: { room_id: string }) => r.room_id === room)).toMatchObject({
      members: [expect.objectContaining({ member_id: 'default', profile: 'default', handle: 'hermes', display_name: 'Hermes' }), expect.anything()],
      created_at: expect.any(Number),
      updated_at: expect.any(Number),
    })
  })

  it('takes a message, and a member answers it in the log', async () => {
    const sent = await socket.request('groups.send', { room_id: room, event_id: 'contract-1', payload: { text: '@hermes hi [[say: Hello room]]', thread_id: 'main' } })
    expect(sent.event).toMatchObject({ event_id: expect.any(String), kind: 'message.user' })

    let events: RoomEvent[] = []
    for (let i = 0; i < 60 && !events.some((e) => e.kind === 'turn.settled'); i++) {
      await sleep(1000)
      events = (await log()).events
    }
    const said = events.find((e) => e.kind === 'message.member')!
    expect(said.payload).toMatchObject({ text: 'Hello room', member_id: 'default', round_index: expect.any(Number) })
    expect(said).toMatchObject({ seq: expect.any(Number), created_at: expect.any(Number) })
    expect(events.map((e) => e.kind)).toEqual(expect.arrayContaining(['message.user', 'message.member', 'turn.settled']))
  })

  it('reports the room’s state, with what’s waiting', async () => {
    const state = await socket.request('groups.state', { room_id: room })
    expect(state.room).toMatchObject({ room_id: room, latest_seq: expect.any(Number) })
    expect(state.driver_status).toMatchObject({ working: false, blocked: false, pending_actions: [] })
  })

  it('reads the log from a point, for polling', async () => {
    const all = await log()
    const tail = await log(all.latest_seq - 1)
    expect(tail.events.map((e) => e.seq)).toEqual([all.latest_seq])
    expect(tail.has_more).toBe(false)
  })

  it('keeps each member’s side as a hidden chat named after the room', async () => {
    const { sessions } = await socket.request('session.list', { profile: 'default', title: `Group: ${room}`, include_hidden: true, limit: 5 })
    expect(sessions[0]).toMatchObject({ title: `Group: ${room}`, source: 'bot_room', id: expect.any(String) })
  })

  it('keeps an agent’s steps there, each turn under the room’s task that its words name', async () => {
    // How src/state/group-steps.ts finds the steps behind what was said.
    await socket.request('groups.send', {
      room_id: room,
      event_id: 'contract-steps',
      payload: { text: '@hermes look [[tool: terminal {"command":"echo murmur-room"}]]', thread_id: 'main' },
    })
    const events = await logUntil(room, (e) => e.filter((x) => x.kind === 'turn.settled').length > 1)
    const said = events.findLast((e) => e.kind === 'message.member')!
    const { sessions } = await socket.request('session.list', { profile: 'default', title: `Group: ${room}`, include_hidden: true, limit: 5 })
    const { messages } = await api.get(`/api/sessions/${sessions[0].id}/messages?${q('default')}&order=latest&limit=100`)
    expect(turnsIn(messages).at(-1)).toMatchObject({ task: said.payload.task_id, whole: true, steps: [{ kind: 'tool', status: 'done' }] })
  })

  it.runIf(GATEWAY && !olderThan(inject('hermes').version, ASKS_SINCE))('answers for several routines an agent suggests there, on its own copy of the room', async () => {
    // (src/state/groups.ts) The room's own yes can't say which ones, so Hermes turns it down.
    const calls = [
      { action: 'create', name: 'Group plants', prompt: 'Remind me to water the plants.', schedule: '0 8 * * *' },
      { action: 'create', name: 'Group rent', prompt: 'Remind me to pay the rent.', schedule: '0 9 1 * *' },
    ].map((args) => ({ name: 'cronjob_manage', arguments: args }))
    await socket.request('groups.send', { room_id: room, event_id: 'contract-suggest', payload: { text: `@hermes go ${toolsTag([{ name: 'tool_call', args: { calls } }])}`, thread_id: 'main' } })
    const { approval, session_id, member_id, task_id, execution_generation, request_id } = await waiting()
    expect(readRoutineApproval(approval)).toMatchObject({ kind: 'new', pick: true, routines: [{ name: 'Group plants' }, { name: 'Group rent' }] })
    expect(await socket.failure('groups.approve', { room_id: room, member_id, task_id, execution_generation, request_id, choice: 'once' })).toMatchObject({ message: 'invalid_params' })

    const mine = await connect((r) => (r.method === 'approval' ? { choice: 'once', include: keeping([1]) } : undefined))
    await mine.request('session.resume', { session_id, profile: 'default', omit_messages: true, source: 'bot_room' })
    expect((await mine.serverRequest('approval')).params.request_id).toBe(request_id)
    await logUntil(room, (e) => e.filter((x) => x.kind === 'turn.settled').length > 2)
    mine.close()
    const jobs = (await api.get<{ id: string; name: string; origin?: unknown }[]>('/api/cron/jobs?profile=default')).filter((j) => j.name.startsWith('Group '))
    expect(jobs.map((j) => j.name)).toEqual(['Group rent'])
    // Its chat is the one behind the room, which nobody sees: the reader has to tell (server/watch.ts).
    expect(madeIn(jobs[0])).toBe(session_id)
    expect(await api.get(`/api/sessions/${session_id}?profile=default`)).toMatchObject({ source: 'bot_room' })
    for (const j of jobs) await api.delete(`/api/cron/jobs/${j.id}?profile=default`)
  })

  it.skipIf(olderThan(inject('hermes').version, '1.1.0'))('asks before a step in an agent’s browser, which only Hermes’s words tell from a command', async () => {
    const code = 'new_tab("https://www.example.com/shop")'
    const approval = await askedBefore({ name: 'browser_exec', args: { code } })
    expect(approval).not.toHaveProperty('pattern_key')
    expect(readBrowserApproval(approval)).toEqual({ sites: ['example.com'], code })
  })

  it('asks before an agent edits a file it goes by, and since 1.1.2 says what changes', async () => {
    const path = '/opt/data/contract-room/AGENTS.md'
    const { command, description, file_diff } = await askedBefore({ name: 'write_file', args: { path, content: '# Room\n' } })
    expect(readWriteApproval({ command: command as string, description: description as string, fileDiff: file_diff })).toEqual({
      kind: 'instructions',
      files: [olderThan(inject('hermes').version, '1.1.2') ? { path: 'AGENTS.md', lines: [] } : { path, how: 'new', lines: [{ is: 'comes', text: '# Room' }] }],
    })
  })

  it('is renamed, logging the new name', async () => {
    const renamed = await socket.request('groups.rename', { room_id: room, event_id: 'rn-contract', name: 'Renamed' })
    expect(renamed.room.name).toBe('Renamed')
    expect((await log()).events.at(-1)).toMatchObject({ kind: 'room.renamed', payload: { name: 'Renamed' } })
  })

  it('is disbanded, and then is neither listed nor read', async () => {
    await socket.request('groups.disband', { room_id: room })
    // Murmur takes a room it can't read for gone once Hermes stops listing it (src/state/groups.ts
    // isGone): its gateway answers a disbanded room's reads with invalid_params, not 4112.
    const { rooms } = await socket.request('groups.list', { limit: 200 })
    expect(rooms.map((r: { room_id: string }) => r.room_id)).not.toContain(room)
    await socket.failure('groups.log', { room_id: room, since_seq: 0, limit: 10 })
    await socket.failure('groups.state', { room_id: room })
  })
})

// Photos and files sent with a message (src/state/group-files.ts): Hermes keeps
// them with the room, checks each is what it says, and hands them to the agents
// with the message. Murmur offers them where groups.capabilities lists the upload.
describe('a group’s photos and files', () => {
  const files = `murmur-contract-files-${Date.now().toString(36)}`
  const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const pixel = Buffer.from(PIXEL, 'base64')
  const photo = () => new File([pixel], 'pixel.png', { type: 'image/png' })

  beforeAll(async () => {
    startGateway()
    await socket.request('groups.create', {
      room_id: files,
      name: 'Files',
      members: [
        { member_id: 'default', profile: 'default', handle: 'hermes', display_name: 'Hermes' },
        { member_id: member, profile: member, handle: member, display_name: 'Member' },
      ],
    })
  })
  afterAll(async () => {
    await socket.request('groups.disband', { room_id: files }).catch(() => {})
    stopGateway()
  })

  it('says it takes them', async () => {
    const { methods } = await socket.request<{ methods: string[] }>('groups.capabilities', {})
    expect(methods).toEqual(expect.arrayContaining(['groups.attachment.upload', 'groups.attachment.download']))
  })

  it('takes a photo and a file with a message, and hands both to the agent asked', async () => {
    const shot = await uploadToGroup(files, 'contract-up-1', photo(), GROUP_LIMITS.each)
    expect(shot).toEqual({ attachment_id: expect.stringMatching(/^att_/), kind: 'image', name: 'pixel.png', size: pixel.length, mime: 'image/png' })
    // Sent again with the same upload (Try again), it's the one Hermes already has.
    expect(await uploadToGroup(files, 'contract-up-1', photo(), GROUP_LIMITS.each)).toEqual(shot)
    const list = await uploadToGroup(files, 'contract-up-2', new File(['Pack: passport, charger'], 'notes.txt', { type: 'text/plain' }), GROUP_LIMITS.each)
    expect(list).toMatchObject({ kind: 'file', name: 'notes.txt', mime: 'text/plain', size: 23 })

    // As the app sends it: the message says what the file is called where Hermes doesn't.
    setHermesVersions([{ id: '', hermesVersion: inject('hermes').version }])
    const words = '@hermes what are these? [[say: A pixel and a list]]'
    await socket.request('groups.send', {
      room_id: files,
      event_id: 'contract-files-1',
      payload: {
        text: (await leavesNamesOut(null)) ? withFileNames(words, [shot, list]) : words,
        thread_id: 'main',
        attachments: [shot, list],
      },
    })
    const events = await logUntil(files, (e) => e.some((x) => x.kind === 'turn.settled'))
    const asked = events.find((e) => e.kind === 'message.user')!
    // The log names them as they were sent: what the thread draws them from.
    expect(asked.payload.attachments).toEqual([shot, list])
    expect(wordsOf(asked)).toBe(words)
    expect(events.find((e) => e.kind === 'message.member')?.payload).toMatchObject({ text: 'A pixel and a list' })

    // Read back for the thread, by the message they came with.
    const back = await socket.request<{ data_base64: string; mime: string; name: string }>('groups.attachment.download', {
      room_id: files,
      event_id: asked.event_id,
      attachment_id: shot.attachment_id,
    })
    expect(back).toMatchObject({ data_base64: PIXEL, mime: 'image/png', name: 'pixel.png' })

    // The agent got the picture itself (inline, or where Hermes keeps it: by a short name from 1.1, by its hash before)
    // and the file to open, by its name.
    // (Its own turn: the one with tools. Naming the chat afterwards repeats the words, without the files.)
    const body = JSON.stringify(
      (await modelRequests()).find((r) => {
        const sent = JSON.stringify(r.body)
        return sent.includes('[[say: A pixel and a list]]') && sent.includes('"tools":[{')
      })?.body,
    )
    expect(body.includes(PIXEL) || body.includes(`${createHash('sha256').update(pixel).digest('hex')}.png`) || /\/documents\/files\/[a-z-]+\.png/.test(body)).toBe(true)
    expect(body).toContain('notes.txt')
  })

  it.skipIf(UMBREL_IMAGE || olderThan(inject('hermes').version, UNNAMED_SINCE))('still never tells an agent what a file is called on Hermes’s own image', async () => {
    const lease = await uploadToGroup(files, 'contract-up-4', new File(['Until May'], 'lease.txt', { type: 'text/plain' }), GROUP_LIMITS.each)
    await socket.request('groups.send', {
      room_id: files,
      event_id: 'contract-files-3',
      payload: { text: '@hermes until when? [[say: Until May]]', thread_id: 'main', attachments: [lease] },
    })
    await logUntil(files, (e) => e.some((x) => x.kind === 'message.member' && x.payload.text === 'Until May'))
    const body = JSON.stringify((await modelRequests()).find((r) => JSON.stringify(r.body).includes('[[say: Until May]]'))?.body)
    expect(body).toContain('[Shared attachment] file:')
    expect(body, fixed('Files in a group')).not.toContain('lease.txt')
  })

  it('takes photos alone, with no words', async () => {
    const shot = await uploadToGroup(files, 'contract-up-3', photo(), GROUP_LIMITS.each)
    const sent = await socket.request('groups.send', {
      room_id: files,
      event_id: 'contract-files-2',
      payload: { text: '', thread_id: 'main', attachments: [shot] },
    })
    expect(sent.event).toMatchObject({ kind: 'message.user', payload: { text: '', attachments: [shot] } })
  })

  it('turns away a picture that isn’t one, so Murmur names each by its bytes', async () => {
    await socket.failure('groups.attachment.upload', {
      room_id: files,
      upload_id: 'contract-up-bad',
      kind: 'image',
      name: 'fake.png',
      mime: 'image/png',
      data_base64: Buffer.from('not a picture').toString('base64'),
    })
  })
})
