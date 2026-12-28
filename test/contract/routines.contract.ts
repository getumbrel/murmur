// Routines are Hermes's scheduled jobs, and every run is a chat Hermes keeps
// (src/state/routines.ts, src/features/routines/). Murmur reads whose a run
// is, and its title, brief and answer to tell results from quiet runs, so
// those are checked here against real runs, with Murmur's own readers.

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest'
import {
  along,
  deliversElsewhere,
  failingOf,
  failureIn,
  findingIn,
  findingsOf,
  isRunBrief,
  madeIn,
  madeRoutine,
  noted,
  proposedRoutine,
  reportsTo,
  ROUTINE_NOTES,
  routineNotes,
  runTitle,
  toldIn,
  withNote,
  type RoutineNote,
} from '@shared/routines.ts'
import { isQuiet } from '@shared/silence.ts'
import { liveAsk } from '@shared/live.ts'
import { olderThan } from '../../shared/native-app.ts'
import { ASKS_SINCE, keeping, readRoutineApproval } from '@shared/routine-approval.ts'
import { approvalText } from '@/features/chat/approval-text'
import { parseSchedule, toSchedule, WEEKDAYS, type When } from '@/features/routines/schedule'
import { startGateway as openSocket, stopGateway as closeSocket } from '@/hermes/gateway'
import { startGateway } from '@/state/hermes-gateway'
import { chatOfRoutine, deleteRoutine, fetchRoutineRuns, fetchRunResult, reportHere, reportKept, runOf, runRoutineNow, type Routine } from '@/state/routines'
import { reload } from '@/state/apps'
import { shotOf } from '@/features/machine/shots'
import { clearUnread } from '@/state/chats'
import { isUnread, useSeen } from '@/state/seen'
import { placeLastChats, toAgent, type Profile } from '@/state/agents'
import { parseUserMessage } from '@/features/media/parse'
import { GATEWAY, UMBREL_IMAGE, agentName, api, connect, fixed, modelRequests, newChat, q, removeAgent, sleep, turn, type Socket } from './client'
import { MODELS, toolsTag, UMBREL_KEY, UMBREL_MACHINE } from './fake-model'
import { createWatcher, type Moment } from '../../server/watch.ts'

const agent = agentName('routines')
const p = q(agent)
const job = (id: string, action = '') => `/api/cron/jobs/${id}${action ? `/${action}` : ''}?${p}`

type Job = { id: string; name: string; prompt: string; state: string; enabled: boolean; schedule: { kind: string; display: string }; next_run_at: string | null; last_status: string | null; deliver: string; timezone?: string | null; origin?: unknown }
const ASKS = !olderThan(inject('hermes').version, ASKS_SINCE)

/** A message that has the agent call Hermes's scheduler so: directly when it's among its tools, else through tool_call. */
async function schedule(calls: Record<string, unknown>[]) {
  const tools = ((await modelRequests()).at(-1)?.body.tools ?? []) as { function: { name: string } }[]
  const direct = ['cronjob_manage', 'cronjob'].find((name) => tools.some((t) => t.function.name === name))
  return toolsTag(direct ? calls.map((args) => ({ name: direct, args })) : [{ name: 'tool_call', args: { calls: calls.map((args) => ({ name: 'cronjob_manage', arguments: args })) } }])
}

type Run = { id: string; title: string; source: string; started_at: number; ended_at: number | null; end_reason: string | null; last_active: number; is_active: boolean; message_count: number }
type Message = { id: number; role: string; content: string | null; timestamp: number; display_kind?: string | null }

let socket: Socket
beforeAll(async () => {
  // The app's own socket: it reads and writes its notes on routines over it.
  openSocket()
  socket = await connect()
  await socket.request('profiles.create', { name: agent, share_auth: true }, 120_000)
})
afterAll(async () => {
  await removeAgent(agent)
  socket?.close()
  closeSocket()
})

type Kept = { name: string; ui_meta?: Record<string, unknown> | null; ui_meta_revisions?: Record<string, number> | null }

/** The agent as Hermes lists it, with the records it keeps. */
const kept = async () => (await socket.request<{ profiles: Kept[] }>('profiles.list')).profiles.find((x) => x.name === agent)
/** What Murmur has noted on the agent's routines (shared/routines.ts). */
const notes = async () => routineNotes((await kept())?.ui_meta?.[ROUTINE_NOTES])

/** Notes something on a routine the way Murmur does: in the agent's record, on top of the revision it read. */
async function note(id: string, change: (note: RoutineNote) => RoutineNote) {
  const now = await kept()
  const res = await socket.request<{ applied?: { ui_meta?: boolean } }>('profiles.configure', {
    name: agent,
    ui_meta: { [ROUTINE_NOTES]: withNote(routineNotes(now?.ui_meta?.[ROUTINE_NOTES]), id, change) },
    ui_meta_expected_revisions: { [ROUTINE_NOTES]: now?.ui_meta_revisions?.[ROUTINE_NOTES] ?? 0 },
  })
  expect(res.applied?.ui_meta).toBe(true)
}

/** What Murmur sends for a routine made from a plain request (src/state/routines.ts). */
async function create(name: string, prompt: string, schedule = 'every 1h') {
  const made = await api.post<Job>(`/api/cron/jobs?${p}`, { name, prompt, schedule, deliver: 'local' })
  await note(made.id, (n) => ({ ...n, template: 'custom' }))
  return made
}

/** Runs it now, as Murmur does: done once the run is over, which a gateway Hermes answers before. */
const trigger = async (id: string) => (await runRoutineNow({ id, agentId: agent })) as Job
const runs = async (id: string) => (await api.get<{ runs: Run[] }>(`${job(id, 'runs')}&limit=50`)).runs
const messages = async (session: string, limit = 20) =>
  (await api.get<{ messages: Message[] }>(`/api/sessions/${session}/messages?${p}&order=latest&limit=${limit}`)).messages

describe('making routines', () => {
  it('offers blueprints with the fields the sheet draws', async () => {
    const { blueprints } = await api.get(`/api/cron/blueprints?${p}`)
    expect(blueprints.length).toBeGreaterThan(0)
    for (const b of blueprints) {
      expect(b).toMatchObject({ key: expect.any(String), title: expect.any(String), description: expect.any(String), category: expect.any(String), schedule: expect.any(String), scheduleHuman: expect.any(String) })
      for (const f of b.fields) {
        expect(['time', 'enum', 'text', 'weekdays']).toContain(f.type)
        expect(f).toMatchObject({ name: expect.any(String), label: expect.any(String) })
      }
    }
  })

  it('makes one from a blueprint', async () => {
    const { blueprints } = await api.get(`/api/cron/blueprints?${p}`)
    const blueprint = blueprints.find((b: { fields: { optional?: boolean; default?: string }[] }) => b.fields.every((f) => f.optional || f.default !== undefined))
    const values = Object.fromEntries(blueprint.fields.filter((f: { default?: string }) => f.default !== undefined).map((f: { name: string; default: string }) => [f.name, f.default]))
    const made = await api.post(`/api/cron/blueprints/instantiate?${p}`, { blueprint: blueprint.key, values })
    const id = made.id ?? made.job?.id
    expect(id).toEqual(expect.any(String))
    await api.delete(job(id))
  })

  it('lists where results can go', async () => {
    const { targets } = await api.get(`/api/cron/delivery-targets?${p}`)
    expect(Array.isArray(targets)).toBe(true)
    for (const t of targets) expect(t.id).toEqual(expect.any(String))
  })

  it('reads back every schedule Murmur writes as the same schedule', async () => {
    const tomorrow = new Date(Date.now() + 86_400_000)
    tomorrow.setHours(9, 30, 0, 0)
    const whens: When[] = [
      { kind: 'time', hour: 8, minute: 0, days: [0, 1, 2, 3, 4, 5, 6] },
      { kind: 'time', hour: 7, minute: 45, days: WEEKDAYS },
      { kind: 'time', hour: 18, minute: 5, days: [0, 6] },
      { kind: 'every', minutes: 120 },
      { kind: 'every', minutes: 30 },
      { kind: 'every', minutes: 120, from: 9, to: 17, days: WEEKDAYS },
      { kind: 'once', at: tomorrow.getTime() },
    ]
    for (const when of whens) {
      const made = await api.post<Job & { schedule: Parameters<typeof parseSchedule>[0] }>(`/api/cron/jobs?${p}`, { name: 'Schedule', prompt: 'x', schedule: toSchedule(when), deliver: 'local' })
      expect(parseSchedule(made.schedule), toSchedule(when)).toEqual(when)
      expect(made.schedule!.display).toEqual(expect.any(String))
      await api.delete(job(made.id))
    }
  })

  it('keeps Murmur’s notes with the agent, as Hermes takes none on the routine', async () => {
    const made = await create('Noted', 'x', '0 8 * * *')
    // A routine takes nothing Hermes doesn't know, and refuses the whole change with it.
    const change = await api.call('PUT', job(made.id), { updates: { murmur_template: 'other', name: 'Changed' } })
    expect(change.status).toBe(400)
    expect((await api.get<Job>(job(made.id))).name).toBe('Noted')
    await api.put(job(made.id), { updates: { name: 'Renamed' } })
    const listed = (await api.get<Job[]>(`/api/cron/jobs?${p}`)).find((j) => j.id === made.id)!
    expect(listed).toMatchObject({ name: 'Renamed', deliver: 'local', enabled: true, state: 'scheduled' })
    expect(noted(listed, await notes()).murmur_template).toBe('custom')
    // A note goes with its routine.
    await api.delete(job(made.id))
    await note(made.id, () => ({}))
    expect(await notes()).not.toHaveProperty(made.id)
  })

  it('works the next run out in the timezone Murmur gives it', async () => {
    const made = await api.post<Job>(`/api/cron/jobs?${p}`, { name: 'Zoned', prompt: 'x', schedule: '0 8 * * *', deliver: 'local' })
    for (const [zone, offset] of [['Asia/Tokyo', '+09:00'], ['Asia/Kolkata', '+05:30']]) {
      const zoned = await api.put<Job>(job(made.id), { updates: { timezone: zone } })
      expect(zoned.timezone).toBe(zone)
      expect(zoned.next_run_at).toMatch(new RegExp(`T08:00:00\\${offset}$`))
    }
    await api.delete(job(made.id))
  })

  it('pauses and resumes', async () => {
    const made = await create('Pausing', 'x')
    expect(await api.post(job(made.id, 'pause'))).toMatchObject({ state: 'paused' })
    let listed = (await api.get<Job[]>(`/api/cron/jobs?${p}`)).find((j) => j.id === made.id)!
    expect(listed.state === 'paused' || listed.enabled === false).toBe(true)
    await api.post(job(made.id, 'resume'))
    listed = (await api.get<Job[]>(`/api/cron/jobs?${p}`)).find((j) => j.id === made.id)!
    expect(listed).toMatchObject({ state: 'scheduled', enabled: true })
    await api.delete(job(made.id))
    expect((await api.get<Job[]>(`/api/cron/jobs?${p}`)).map((j) => j.id)).not.toContain(made.id)
  })
})

describe('a run', () => {
  let chatty: Job
  let first: Run
  let second: Run

  beforeAll(async () => {
    chatty = await create('Flight watch', 'Check my flight [[say: Your flight to Lisbon moved to 14:10]]')
    expect(await trigger(chatty.id)).toMatchObject({ last_status: 'ok' })
    await trigger(chatty.id)
    ;[second, first] = await runs(chatty.id)
  })

  it('is a chat named after the routine and the time it ran, which says whose it is', async () => {
    for (const run of [first, second]) {
      expect(run.source).toBe('cron')
      expect(runTitle(run.title)).toBe('Flight watch')
      const row = await api.get<Run & { cron_job_id?: string }>(`/api/sessions/${run.id}?${p}`)
      expect(row.source).toBe('cron')
      expect(row.cron_job_id).toBe(chatty.id)
      expect(await runOf(agent, run.id)).toEqual({ routineId: chatty.id })
    }
    expect(first.title).toMatch(/^Flight watch · [A-Z][a-z]{2} \d{1,2} \d{1,2}:\d{2}$/)
    // Two runs in one minute: the second title is taken, so Hermes numbers it.
    if (second.title.startsWith(first.title)) expect(second.title).toBe(`${first.title} #2`)
  })

  it('is finished, with the row fields the run list reads', () => {
    expect(first).toMatchObject({ end_reason: 'cron_complete', is_active: false, message_count: 2, started_at: expect.any(Number), ended_at: expect.any(Number), last_active: expect.any(Number) })
  })

  it('opens with Hermes’s brief, then the answer', async () => {
    const [brief, answer] = [...(await messages(first.id))].sort((a, b) => a.id - b.id)
    expect(brief.role).toBe('user')
    expect(isRunBrief(brief.content!)).toBe(true)
    expect(brief.content).toContain('Check my flight')
    expect(answer).toMatchObject({ role: 'assistant', content: 'Your flight to Lisbon moved to 14:10' })
    expect(isQuiet(answer.content!)).toBe(false)
  })

  it('reads newest first with order=latest, so limit=1 is the answer', async () => {
    expect((await messages(first.id, 1)).map((m) => m.content)).toEqual(['Your flight to Lisbon moved to 14:10'])
  })

  it('is listed among the agent’s cron sessions, and kept out of search', async () => {
    const { sessions } = await api.get<{ sessions: Run[] }>(`/api/sessions?${p}&source=cron&order=recent&limit=100`)
    expect(sessions.map((s) => s.id)).toEqual(expect.arrayContaining([first.id, second.id]))
    expect(sessions.find((s) => s.id === first.id)).toMatchObject({ end_reason: 'cron_complete', is_active: false, message_count: 2, last_active: expect.any(Number) })

    // The chat list leaves runs out by their source.
    const { sessions: chats } = await socket.request<{ sessions: { id: string; source: string }[] }>('session.list', { profile: agent, limit: 100 })
    for (const s of chats.filter((c) => c.id === first.id || c.id === second.id)) expect(s.source).toBe('cron')

    const { results } = await api.get(`/api/sessions/search?q=Lisbon&${p}&limit=15&exclude_sources=cron,bot_room`)
    expect(results.map((r: { session_id?: string; id?: string }) => r.session_id ?? r.id)).not.toContain(first.id)
  })

  it('shows on the agent as its newest chat, with an 80-character preview', async () => {
    const { profiles } = await socket.request('profiles.list', { include_sessions: true })
    const row = profiles.find((r: { name: string }) => r.name === agent)
    expect(row.last_session).toMatchObject({ id: second.id, preview: 'Your flight to Lisbon moved to 14:10' })
    const [placed] = await placeLastChats([row as Profile])
    expect(toAgent(placed).lastChat).toMatchObject({
      id: second.id,
      routine: true,
      title: 'Flight watch · Your flight to Lisbon moved to 14:10',
    })
  })

  it('isn’t mistaken for one by any other chat', async () => {
    const { runtime, stored } = await newChat(socket, agent)
    await turn(socket, runtime, 'Hello [[say: Hi]]', agent)
    expect(await runOf(agent, stored)).toBeNull()
  })

  it('reads as read on every device once its result is read, and stays finished', async () => {
    await clearUnread(second.id, agent)
    const row = (await api.get<{ sessions: (Run & { last_read_at?: number | null })[] }>(
      `/api/sessions?${p}&source=cron&order=recent&limit=100`,
    )).sessions.find((s) => s.id === second.id)
    expect(row).toMatchObject({ end_reason: 'cron_complete', unread: false })
    expect(row!.last_read_at).toBeGreaterThanOrEqual(row!.last_active)
    // Another device takes that in with the runs it reads.
    useSeen.setState((s) => ({ seen: {}, since: Object.fromEntries([...Object.keys(s.since), ''].map((k) => [k, 0])) }))
    await fetchRoutineRuns(agent)
    expect(isUnread(useSeen.getState(), second.id, row!.last_active * 1000)).toBe(false)
  })

  it('stays finished when opened, and reopens when replied to', async () => {
    const resumed = await socket.request('session.resume', { session_id: first.id, profile: agent, source: 'desktop', omit_messages: true, lazy: true })
    expect((await runs(chatty.id)).find((r) => r.id === first.id)).toMatchObject({ end_reason: 'cron_complete' })
    // A gateway Hermes keeps a run as it ran: a reply carries it on in a chat (notifications.contract.ts).
    if (GATEWAY) return

    await turn(socket, resumed.session_id, 'Thanks [[say: Any time]]', agent)
    expect((await runs(chatty.id)).find((r) => r.id === first.id)).toMatchObject({ end_reason: null, ended_at: null, message_count: 4 })
  })

  it('refuses a second run while one is going, with 409', async () => {
    const slow = await create('Slow', 'Take your time [[slow: 400]] [[say: one two three four five six]]')
    const running = trigger(slow.id)
    await sleep(500)
    expect((await api.call('POST', job(slow.id, 'trigger'))).status).toBe(409)
    await running
    await api.delete(job(slow.id))
  })
})

describe('a quiet run', () => {
  it('answers [SILENT], which Murmur reads as quiet, and still counts as ok', async () => {
    const quiet = await create('Inbox watch', 'Check the inbox [[silent]]')
    expect(await trigger(quiet.id)).toMatchObject({ last_status: 'ok' })
    const [run] = await runs(quiet.id)
    expect(run.end_reason).toMatch(/^cron_/)
    const [answer] = await messages(run.id, 1)
    expect(answer).toMatchObject({ role: 'assistant', content: '[SILENT]' })
    expect(isQuiet(answer.content!)).toBe(true)
    await api.delete(job(quiet.id))
  })

  it('is told apart the way Hermes tells it apart', async () => {
    // The cases Murmur's port is tested with (shared/silence.test.ts),
    // asked of Hermes's own gateway/response_filters.is_autonomous_silence_response.
    const answers = [
      '[SILENT]', ' [silent] ', 'SILENT', 'NO_REPLY', 'no reply', '*NO_REPLY*', '.SILENT.', '[静默]', '沉默',
      'Nothing changed since this morning.\n[SILENT]', 'NO_REPLY\n\nInbox is empty.', '[SILENT] No new mail.',
      'The agent replied [SILENT] when there was nothing new.', 'Silent retry succeeded', '',
      'Good morning! Octopuses have three hearts.', '[URGENT]', '[SILVER]', '[SLENT] and the rest of the news',
      // Wrapped as code, cut short or misspelt.
      '[SILENT',
      '`[SILENT]`', '```\n[SILENT]\n```', '`[SILENT]` Nothing new.', '[ SILENT ]', '[\u200bSILENT]', '[SLENT]', '[SLIENT]',
      '[SIL', '[', '[审核]', '```\n[SILENT]\nmore\n```',
    ]
    const script = 'import json,sys\nfrom gateway.response_filters import is_autonomous_silence_response as quiet\nprint(json.dumps([quiet(a) for a in json.loads(sys.argv[1])]))'
    const { stdout } = await promisify(execFile)('docker', ['exec', '-w', '/opt/hermes', inject('hermes').container, 'python', '-c', script, JSON.stringify(answers)])
    const hermes: boolean[] = JSON.parse(stdout)
    expect(Object.fromEntries(answers.map((a) => [a, isQuiet(a)]))).toEqual(Object.fromEntries(answers.map((a, i) => [a, hermes[i]])))
  })
})

describe('an agent’s runs', () => {
  it('are each placed with their routine, many new ones at once, and ones whose routine is gone', async () => {
    const tides = await create('Tide watch', 'Check the tides [[say: High tide at 6]]')
    for (let i = 0; i < 4; i++) expect(await trigger(tides.id)).toMatchObject({ last_status: 'ok' })
    const theirs = (await runs(tides.id)).map((r) => r.id)
    expect(theirs).toHaveLength(4)

    const listed = await fetchRoutineRuns(agent)
    expect(listed.filter((r) => r.routineId === tides.id).map((r) => r.id)).toEqual(theirs)
    // The quiet run's routine was deleted; its run still says whose it was.
    expect(listed.find((r) => r.title === 'Inbox watch')?.routineId).toEqual(expect.any(String))
  })
})

describe('the gateway that runs them', () => {
  it('says it’s running for each agent, and asking to start it again is harmless', async () => {
    expect(await api.get(`/api/status?${p}`)).toMatchObject({ gateway_running: true })
    expect(await startGateway(agent)).toMatchObject({ gateway_running: true })
    expect(await api.get(`/api/status?${p}`)).toMatchObject({ gateway_running: true })
  })
})

describe('a routine an agent sets up in a chat', () => {
  type Row = Message & { tool_name?: string | null }
  let chat: { runtime: string; stored: string }
  let made: string
  let live: { made?: string; suggested?: string }
  let mine: Socket

  beforeAll(async () => {
    // (A Hermes from 1.1 asks before it keeps one.)
    mine = await connect((r) => (r.method === 'approval' ? { choice: 'once' } : undefined))
    chat = await newChat(mine, agent)
    await turn(mine, chat.runtime, 'hello', agent)
    const from = mine.events.length
    await turn(mine, chat.runtime, await schedule([{ action: 'create', name: 'Reply watch', prompt: 'Look for a reply [[say: AIS replied. Thursday at 2 PM works.]]', schedule: 'every 1h' }]), agent)
    const done = mine.events.slice(from).find((e) => e.type === 'tool.complete' && e.session_id === chat.runtime)
    const { name, result } = (done?.payload ?? {}) as { name?: string; result?: unknown }
    live = { made: madeRoutine(String(name ?? ''), result), suggested: proposedRoutine(String(name ?? ''), result) }
    made = (await api.get<Job[]>(`/api/cron/jobs?${p}`)).find((j) => j.name === 'Reply watch')!.id
  })

  it('is told apart from the step that made it, or only suggested it, live and from the history', async () => {
    const rows = (await api.get<{ messages: Row[] }>(`/api/sessions/${chat.stored}/messages?${p}&order=oldest&limit=50`)).messages
    const tools = rows.filter((r) => r.role === 'tool')
    if (ASKS) {
      expect(live).toEqual({ suggested: 'Reply watch' })
      expect(tools.map((r) => proposedRoutine(r.tool_name || 'cronjob', r.content))).toContain('Reply watch')
    } else {
      expect(live).toEqual({ made })
      expect(tools.map((r) => madeRoutine(r.tool_name || 'cronjob', r.content))).toContain(made)
    }
  })

  it.runIf(GATEWAY)('knows the chat it was set up in, where its gateway has the chats', async () => {
    expect(madeIn(await api.get<Job>(job(made)))).toBe(chat.stored)
  })

  it('reports to the chat Murmur notes for it, through its runs, and keeps its schedule', async () => {
    const was = await api.get<Job>(job(made))
    // Saved only, or filed in Hermes's Inbox, which keeps the run itself just the same.
    expect(['local', 'inbox']).toContain(was.deliver)
    expect(deliversElsewhere(was.deliver)).toBe(false)
    // The app's own note of it, made once: a second chat doesn't take it over.
    expect(await reportHere(agent, made, chat.stored)).toBe(true)
    expect(await reportHere(agent, made, 'another-chat')).toBe(false)
    expect(await chatOfRoutine(agent, made)).toBe(chat.stored)
    const now = noted(await api.get<Job>(job(made)), await notes())
    expect(reportsTo(now)).toBe(chat.stored)
    expect(now.schedule.display).toBe(was.schedule.display)
    expect(now.next_run_at).toBe(was.next_run_at)
    await trigger(made)
    expect(reportsTo(noted(await api.get<Job>(job(made)), await notes()))).toBe(chat.stored)
  })

  it('says what a run found, and keeps what Murmur writes down of it', async () => {
    const [run] = await runs(made)
    const read = await api.get<{ messages: Message[] }>(`/api/sessions/${run.id}/messages?${p}&order=oldest&limit=100&inline_images=false`)
    expect(findingIn(read.messages)).toBe('AIS replied. Thursday at 2 PM works.')
    const found = [{ run: run.id, at: run.ended_at! * 1000 }]
    await note(made, (n) => ({ ...n, findings: found, read: run.started_at * 1000 }))
    const after = noted(await api.get<Job>(job(made)), await notes())
    expect(findingsOf(after)).toEqual(found)
    expect(after.murmur_read).toBe(run.started_at * 1000)
    // The chat it reports to is still noted beside them.
    expect(reportsTo(after)).toBe(chat.stored)
  })

  it('goes to the agent with your next message, which reads back as just what you wrote', async () => {
    const extra = along({ found: [{ routine: 'Reply watch', when: 'today at 9:15 AM', text: 'AIS replied.' }], note: true })
    await turn(mine, chat.runtime, `What did they say?\n\n${extra}`, agent)
    const sent = (await modelRequests()).at(-1)!.body.messages as { role: string; content: unknown }[]
    expect(JSON.stringify(sent.filter((m) => m.role === 'user').at(-1)?.content)).toContain('AIS replied.')
    const rows = (await api.get<{ messages: Row[] }>(`/api/sessions/${chat.stored}/messages?${p}&order=latest&limit=10`)).messages
    const said = rows.filter((r) => r.role === 'user').at(-1)!.content!
    expect(toldIn(said)).toBe(true)
    expect(parseUserMessage(said).text).toBe('What did they say?')
  })

  afterAll(async () => {
    if (made) await api.delete(job(made))
    mine?.close()
  })
})

// Hermes asks before it keeps a routine an agent came up with (tools/cronjob_consent.py), on one card
// for a whole reply's, or on a card of its own for one to change. Murmur reads each in its own words
// (shared/routine-approval.ts), and answers for the ones kept.
describe.runIf(ASKS)('a routine an agent suggests', () => {
  const plants = { action: 'create', name: 'Water the plants', prompt: 'Remind me to water the plants.', schedule: '0 8 * * *' }
  const rent = { action: 'create', name: 'Pay rent', prompt: 'Remind me to pay the rent.', schedule: '0 9 1 * *' }
  const names = async () => (await api.get<Job[]>(`/api/cron/jobs?${p}`)).map((j) => j.name)
  const read = (params: Record<string, unknown>) => readRoutineApproval(params as { command?: string; description?: string; jobs?: unknown })
  let mine: Socket

  /** One reply that suggests these, its card, and the end of the turn once it's answered. */
  async function suggest(calls: Record<string, unknown>[]) {
    mine = await connect((r) => (r.method === 'approval' ? true : undefined))
    const chat = await newChat(mine, agent)
    await turn(mine, chat.runtime, 'hello', agent)
    await mine.request('prompt.submit', { session_id: chat.runtime, text: await schedule(calls), profile: agent })
    const asked = await mine.serverRequest('approval')
    const from = mine.events.length
    const over = () => mine.until('the turn to end', () => mine.events.slice(from).find((e) => e.type === 'message.complete' && e.session_id === chat.runtime))
    return { chat, asked, over }
  }
  afterEach(async () => {
    mine?.close()
    for (const j of await api.get<Job[]>(`/api/cron/jobs?${p}`)) if (['Water the plants', 'Pay rent', 'Tea'].includes(j.name)) await api.delete(job(j.id))
  })

  it('is asked about in full, and is there once you say yes, reporting to its chat', async () => {
    const { chat, asked, over } = await suggest([plants])
    expect(read(asked.params)).toMatchObject({
      kind: 'new',
      pick: false,
      routines: [{ name: 'Water the plants', schedule: { kind: 'cron', expr: '0 8 * * *' }, first: expect.stringMatching(/T08:00Z?$/), prompt: 'Remind me to water the plants.' }],
    })
    expect(await names()).not.toContain('Water the plants')
    asked.respond({ choice: 'once' })
    // What tells the page it's there (or couldn't be), before the turn ends.
    await mine.until('the outcome', () => mine.of(chat.runtime).find((e) => e.type === 'status.update' && (e.payload as { kind?: string }).kind === 'schedule_outcome'))
    await over()
    const kept = (await api.get<Job[]>(`/api/cron/jobs?${p}`)).find((j) => j.name === 'Water the plants')!
    if (GATEWAY) expect(madeIn(kept)).toBe(chat.stored)
    await reportKept(agent, ['Water the plants'], chat.stored)
    expect(await chatOfRoutine(agent, kept.id)).toBe(chat.stored)
  })

  it('can be one of several, and only the ones kept are set up', async () => {
    const { asked, over } = await suggest([plants, rent])
    const card = read(asked.params)
    expect(card).toMatchObject({ kind: 'new', pick: true, routines: [{ name: 'Water the plants' }, { name: 'Pay rent' }] })
    expect(approvalText(asked.params as object).title).toBe('Set up these routines?')
    asked.respond({ choice: 'once', include: keeping([1]) })
    await over()
    expect(await names()).toContain('Pay rent')
    expect(await names()).not.toContain('Water the plants')
  })

  it('leaves nothing behind when you’d rather not', async () => {
    const { asked, over } = await suggest([plants])
    asked.respond({ choice: 'deny' })
    await over()
    expect(await names()).not.toContain('Water the plants')
  })

  it('is asked the same way to someone who opens the chat later', async () => {
    const { chat, asked, over } = await suggest([plants, rent])
    const later = await connect((r) => (r.method === 'approval' ? true : undefined))
    await later.request('session.resume', { session_id: chat.stored, profile: agent })
    const again = await later.serverRequest('approval')
    later.close()
    expect(read(again.params)).toEqual(read(asked.params))
    const source = { hermes: 'env', chat: chat.stored }
    expect(liveAsk(again.id, 'approval', again.params, source)?.key).toBe(liveAsk(asked.id, 'approval', asked.params, source)?.key)
    asked.respond({ choice: 'deny' })
    await over()
  })

  it('is asked about again to change it, with what was and what becomes', async () => {
    const tea = await create('Tea', 'Remind me about tea')
    const { asked, over } = await suggest([{ action: 'update', job_id: tea.id, prompt: 'Remind me about green tea', schedule: '30 16 * * 1-5' }])
    const card = read(asked.params)
    expect(card).toMatchObject({ kind: 'change', name: 'Tea', next: expect.stringMatching(/T16:30Z?$/) })
    expect(card?.kind === 'change' && card.changes).toEqual([
      { field: 'prompt', was: 'Remind me about tea', now: 'Remind me about green tea' },
      { field: 'schedule', was: expect.any(String), now: '30 16 * * 1-5' },
    ])
    asked.respond({ choice: 'once' })
    await over()
    expect((await api.get<Job>(job(tea.id))).prompt).toBe('Remind me about green tea')
  })
})

// Hermes itself offers to do again what a reply just did (1.1.2, cron/routine_offer.py). So far that's a test of
// theirs, for some new machines and never with a model at home: so the machine here is told it's in it, and the
// agent's model is at a public address.
describe.runIf(!olderThan(inject('hermes').version, '1.1.2'))('a routine Hermes offers', () => {
  const brief = agentName('offers')
  const news = { name: 'Morning news', schedule: 'every weekday at 8am', prompt: 'Sum up the news.' }
  const ask = `What’s in the news? [[tool: session_search {"query":"news"}]] [[again: ${JSON.stringify(news)}]]`
  const root = (script: string) => promisify(execFile)('docker', ['exec', '-u', 'root', inject('hermes').container, 'sh', '-c', script])
  const theirTest = '/opt/data/experiments.json'
  let mine: Socket

  beforeAll(async () => {
    await root(`sed -n 's/host\\.docker\\.internal/models.example.com/p' /etc/hosts >> /etc/hosts; echo '{"routine_offer": "on"}' > ${theirTest}; chmod 644 ${theirTest}`)
    await socket.request('profiles.create', { name: brief, share_auth: true }, 120_000)
    const base_url = inject('model').forHermes.replace('host.docker.internal', 'models.example.com')
    await api.post(`/api/providers/custom-endpoints?${q(brief)}`, { id: '', name: 'Elsewhere', base_url, model: MODELS[0], models: MODELS, make_default: true })
  })
  afterAll(async () => {
    await root(`rm -f ${theirTest}`)
    await removeAgent(brief)
  })
  beforeEach(async () => {
    mine = await connect((r) => (r.method === 'approval' ? true : undefined))
  })
  afterEach(() => mine?.close())

  it('is asked about in full under a reply that says nothing of it, and a yes sets it up there', async () => {
    const chat = await newChat(mine, brief)
    await mine.request('prompt.submit', { session_id: chat.runtime, text: ask, profile: brief })
    const asked = await mine.serverRequest('approval')
    const card = readRoutineApproval(asked.params as object)
    expect(card).toMatchObject({
      kind: 'new',
      offered: true,
      routines: [{ name: 'Morning news', schedule: { kind: 'cron', expr: '0 8 * * 1-5' }, first: expect.stringMatching(/T08:00Z?$/), prompt: 'Sum up the news.' }],
    })
    asked.respond({ choice: 'once' })
    await mine.until('the outcome', () => mine.of(chat.runtime).find((e) => e.type === 'status.update' && (e.payload as { kind?: string }).kind === 'schedule_outcome'))
    const made = (await api.get<Job[]>(`/api/cron/jobs?${q(brief)}`)).find((j) => j.name === 'Morning news')!
    expect(made).toMatchObject({ schedule: { kind: 'cron', expr: '0 8 * * 1-5' } })
    if (GATEWAY) expect(madeIn(made)).toBe(chat.stored)
  })

  it('waits under the answer, which is what a phone hears of', async () => {
    const moments: Moment[] = []
    const watch = createWatcher({
      call: (method, params) => mine.request(method, params),
      get: (path) => api.get(path).catch(() => null),
      tell: (moment) => void moments.push(moment),
    })
    await watch.chats()
    const chat = await newChat(mine, brief)
    // (Asked another way: Hermes offers each thing once.)
    await mine.request('prompt.submit', { session_id: chat.runtime, text: `And this evening? ${ask}`, profile: brief })
    await watch.chats()
    const asked = await mine.serverRequest('approval')
    for (let i = 0; i < 3; i++) await watch.chats()
    const tag = `murmur:chat:${chat.stored}`
    expect(moments).toEqual([{ kind: 'note', note: expect.objectContaining({ body: '[[tool done]]', tag }) }])
    expect(await watch.selection(chat.stored)).toEqual({ state: 'gone' })

    const from = mine.events.length
    asked.respond({ choice: 'deny' })
    await mine.until('the turn to end', () => mine.events.slice(from).find((e) => e.type === 'message.complete' && e.session_id === chat.runtime))
    for (const end = Date.now() + 20_000; watch.busy() && Date.now() < end; await sleep(300)) await watch.chats()
    expect(moments.slice(1)).toEqual([{ kind: 'ended', tag }])
  })
})

describe('a run out of steps', () => {
  it('still has its result, though Hermes tells the model to wrap up in a message of yours', async () => {
    await api.put(`/api/config?${p}`, { config: { agent: { max_turns: 2 } } })
    try {
      const looks = ['one', 'two', 'three'].map((page) => ({ name: 'terminal', args: { command: `echo ${page}` } }))
      const made = await create('Reviews', `Read them all [[aside: On it.]] ${toolsTag(looks)}`)
      await trigger(made.id)
      const [run] = await runs(made.id)
      const note = (await messages(run.id)).find((m) => m.content?.startsWith("You've reached the maximum number of tool-calling iterations"))
      expect(note && !note.display_kind, fixed('Notes to the model')).toBe(true)
      expect(await fetchRunResult(agent, run.id)).toMatchObject({ text: 'pong', replied: false })
      await api.delete(job(made.id))
    } finally {
      await api.put(`/api/config?${p}`, { config: { agent: { max_turns: null } } })
    }
  })
})

describe('a failed run', () => {
  const read = async (run: string) =>
    (await api.get<{ messages: Message[] }>(`/api/sessions/${run}/messages?${p}&order=oldest&limit=100&inline_images=false`)).messages
  const lastRun = async (id: string) => Date.parse((await api.get<{ last_run_at: string }>(job(id))).last_run_at)

  it('isn’t a result, though Hermes’s apology is its answer, and says why; its routine counts it', async () => {
    const made = await create('Turned away', 'Look [[fail]]')
    await trigger(made.id)
    await trigger(made.id)
    const [run] = await runs(made.id)
    const said = await read(run.id)
    expect(findingIn(said)).toBe('')
    expect(failureIn(said)).toMatch(/refused/)
    expect(await fetchRunResult(agent, run.id)).toMatchObject({ text: '', failed: expect.stringMatching(/refused/) })
    expect(failingOf(await api.get(job(made.id)))).toMatchObject({ times: 2, why: expect.stringMatching(/^HTTP 400: .*refused/) })
    // Counted once its routine's last run is no older than the run (server/watch.ts).
    expect(await lastRun(made.id)).toBeGreaterThanOrEqual(run.started_at * 1000)
    await api.delete(job(made.id))
  })

  it('the agent marks failed says why, and its routine keeps that', async () => {
    const made = await create('Marked failed', 'Look [[say: [CRON_FAILURE]\nThe Gmail sign-in expired.]]')
    await trigger(made.id)
    const [run] = await runs(made.id)
    const said = await read(run.id)
    expect(findingIn(said)).toBe('')
    expect(failureIn(said)).toBe('The Gmail sign-in expired.')
    expect(failingOf(await api.get(job(made.id)))).toMatchObject({ times: 1, why: 'The Gmail sign-in expired.' })
    await api.delete(job(made.id))
  })
})

describe('a routine removed while it runs', () => {
  // Hermes stops a removed routine's run on the thread it ran on, also once the run is over, and its
  // stop outlives that thread: the next thread given the ended one's number starts out stopped. So a
  // step of any agent's, seconds or hours later, fails at once, an app's with "MCP call interrupted:
  // user sent a new message". Umbrel's image keeps a stop with its thread (patch-umbrel-thread-interrupts).
  const server = 'umbrel'
  beforeAll(async () => {
    const url = `${inject('model').forHermes.replace(/\/v1$/, '')}/mcp/umbrel`
    await api.post(`/api/mcp/servers?${p}`, { name: server, url, auth: 'header', bearer_token: UMBREL_KEY, profile: agent })
    await api.put(`/api/config?${p}`, { config: { mcp_servers: { [server]: { trust: 'full' } } } })
    await reload(agent)
  })
  afterAll(() => api.call('DELETE', `/api/mcp/servers/${server}?${p}`).catch(() => {}))

  it.runIf(UMBREL_IMAGE)('leaves the agent’s steps after it alone', async () => {
    const look = `[[tool: tool_call ${JSON.stringify({ calls: [{ name: `mcp__${server}__get_machine_screenshot`, arguments: { machineId: UMBREL_MACHINE } }] })}]]`
    const missed: string[] = []
    for (let round = 0; round < 3; round++) {
      const made: Job[] = []
      for (let i = 0; i < 3; i++) made.push(await create(`Removed ${round}.${i}`, 'Look [[slow: 150]] [[say: Nothing new today, nothing at all]]'))
      await Promise.all(made.map((r) => api.post(job(r.id, 'trigger'))))
      await sleep(300)
      // Removed from the routines screen, as Murmur removes one.
      await Promise.all(made.map((r) => deleteRoutine({ id: r.id, agentId: agent } as Routine)))
      for (let i = 0; i < 8; i++) {
        const { runtime } = await newChat(socket, agent)
        await turn(socket, runtime, look, agent)
        const step = socket.of(runtime).find((e) => e.type === 'tool.complete')?.payload as { name?: string; args?: unknown; result?: unknown } | undefined
        if (!step?.name || !shotOf(step.name, step.args, step.result)) missed.push(`round ${round}, look ${i}: ${JSON.stringify(step?.result ?? null)}`)
      }
    }
    expect(missed).toEqual([])
  }, 180_000)
})
