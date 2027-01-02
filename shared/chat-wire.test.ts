import { describe, expect, it, vi } from 'vitest'
import { chatModelOf, forDashboard, gatewayWire, type Prompt } from './chat-wire.ts'

// Murmur's asks in a gateway Hermes's words, and its events folded back into
// the shape the rest of Murmur reads (shared/chat-wire.ts).

type Params = Record<string, unknown>
type Answer = unknown | ((params: Params) => unknown)

/** A gateway Hermes that answers each method as told, and remembers what it was asked. */
function hermes(answers: Record<string, Answer | Answer[]> = {}) {
  const calls: [string, Params][] = []
  const queues = new Map(Object.entries(answers).map(([k, v]) => [k, Array.isArray(v) ? [...v] : [v]]))
  const send = vi.fn(async (method: string, params: Params) => {
    calls.push([method, params])
    const queue = queues.get(method)
    const next = queue && (queue.length > 1 ? queue.shift() : queue[0])
    const answer = typeof next === 'function' ? (next as (p: Params) => unknown)(params) : next
    if (answer instanceof Error) throw answer
    return (answer ?? {}) as never
  })
  const asked = (method: string) => calls.filter(([m]) => m === method).map(([, p]) => p)
  return { send, calls, asked }
}

/** A refusal as the gateway sends one: code 4001 with its reason in data. */
const refusal = (reason: string, data: Params = {}) => Object.assign(new Error(reason), { code: 4001, data: { reason, ...data } })

const delta = (session_id: string, text: string, offset: number, segment = 0, turn_id = 't1') => ({
  type: 'message.delta',
  session_id,
  payload: { text, offset, segment, turn_id },
})

describe('which kind a Hermes is', () => {
  it('is the gateway only when its first frame says the gateway holds the chats', () => {
    expect(chatModelOf({ session_authority: true })).toBe('gateway')
    expect(chatModelOf({ session_authority: false })).toBe('legacy')
    expect(chatModelOf({})).toBe('legacy')
    expect(chatModelOf(undefined)).toBe('legacy')
  })
})

describe('an ask of a Hermes whose dashboard keeps the chats', () => {
  it('starts a project’s chat in its folder, which is all that puts it there, by a name it can be asked for again', () => {
    expect(forDashboard('session.create', { profile: 'atlas', source: 'desktop', project_id: 'p1', cwd: '/launch', request_id: 'press' }))
      .toEqual({ profile: 'atlas', source: 'desktop', cwd: '/launch', cwd_explicit: true, idempotency_key: 'press' })
    expect(forDashboard('session.create', { profile: 'atlas', source: 'desktop' })).toEqual({ profile: 'atlas', source: 'desktop' })
  })

  it('leaves out of a message what only a gateway takes', () => {
    expect(forDashboard('prompt.submit', { session_id: 'rt', text: 'Tea', words: 'Tea', submission_id: 'one', clarify_batch: false })).toEqual({ session_id: 'rt', text: 'Tea' })
  })
})

describe('naming a chat', () => {
  it('is a change to it, and one with a name that’s taken is refused', async () => {
    const h = hermes({ 'session.resume': { session_id: 's', revision: 4, execution_generation: 2 }, 'session.mutate': [{}, refusal('title_conflict')] })
    const wire = gatewayWire(h.send)
    await wire.call('session.resume', { session_id: 's', profile: 'atlas' })
    await wire.call('session.title', { session_id: 's', title: 'Ovens' })
    expect(h.asked('session.mutate')).toEqual([expect.objectContaining({ session_id: 's', operation: 'rename', payload: { title: 'Ovens' }, expected_revision: 4 })])
    await expect(wire.call('session.title', { session_id: 's', title: 'Floors' })).rejects.toThrow()
  })
})

describe('deleting from the list', () => {
  it('gets both numbers from a snapshot when info only gives the policy', async () => {
    const h = hermes({
      'session.info': { source: 'web', lazy: true },
      'session.resume': { session_id: 's', revision: 4, execution_generation: 2, subscription_id: 'temp' },
    })
    await gatewayWire(h.send).call('session.delete', { session_id: 's', profile: 'atlas' })
    expect(h.asked('session.resume')).toEqual([{ session_id: 's', profile: 'atlas', omit_messages: true }])
    expect(h.asked('session.mutate')[0]).toMatchObject({ operation: 'delete', expected_revision: 4, expected_generation: 2, profile: 'atlas' })
  })

  it('leaves no new subscription on refusal and never guesses a missing number', async () => {
    const h = hermes({
      'session.info': new Error('unavailable'),
      'session.resume': { session_id: 's', revision: 4, subscription_id: 'temp' },
    })
    await expect(gatewayWire(h.send).call('session.delete', { session_id: 's', profile: 'atlas' })).rejects.toThrow()
    expect(h.asked('session.mutate')).toEqual([])
    expect(h.asked('session.detach')).toEqual([{ session_id: 's', profile: 'atlas', subscription_id: 'temp' }])
  })

  it('keeps an open chat attached on a busy refusal', async () => {
    const h = hermes({
      'session.resume': { session_id: 's', revision: 4, execution_generation: 2, subscription_id: 'open' },
      'session.mutate': refusal('session_busy'),
    })
    const wire = gatewayWire(h.send)
    await wire.call('session.resume', { session_id: 's' })
    await expect(wire.call('session.delete', { session_id: 's' })).rejects.toMatchObject({ code: 4009 })
    expect(h.asked('session.resume')).toHaveLength(1)
    expect(h.asked('session.detach')).toEqual([])
  })
})

describe('opening a chat', () => {
  it('never asks for its whole history, and says whether a reply is under way', async () => {
    const h = hermes({ 'session.resume': { session_id: 's1', running: false, revision: 3, execution_generation: 2, subscription_id: 'sub' } })
    const wire = gatewayWire(h.send)
    const res = await wire.call<Params>('session.resume', { session_id: 's1', profile: 'atlas', source: 'desktop', omit_messages: true, lazy: true })
    expect(h.asked('session.resume')).toEqual([{ session_id: 's1', omit_messages: true, profile: 'atlas' }])
    expect(res).toMatchObject({ session_id: 's1', status: 'idle' })
    expect(wire.fences('s1')).toEqual({ revision: 3, generation: 2, subscription: 'sub', profile: 'atlas' })
  })

  it('brings in the reply so far, from the start of its last part', async () => {
    const h = hermes({
      'session.resume': { session_id: 's1', running: true, replay_epoch: 'e1', last_sequence: 6 },
      'session.events.since': {
        events: [
          { type: 'message.start', seq: 1, payload: { turn_id: 't1' } },
          { ...delta('s1', 'Thinking it over. ', 0), seq: 2 },
          { type: 'message.interim', seq: 3, payload: { turn_id: 't1', segment: 0 } },
          { type: 'tool.start', seq: 4, payload: { name: 'search' } },
          { ...delta('s1', 'Lisbon is ', 0, 1), seq: 5 },
          { ...delta('s1', 'lovely.', 10, 1), seq: 6 },
        ],
      },
    })
    const wire = gatewayWire(h.send)
    const res = await wire.call<Params>('session.resume', { session_id: 's1' })
    expect(res).toMatchObject({ status: 'working', inflight: { assistant: 'Lisbon is lovely.', streaming: true } })
    expect(h.asked('session.events.since')).toEqual([{ session_id: 's1', replay_epoch: 'e1', last_sequence: 0 }])
    // What follows on goes on from there; what it already has doesn't come twice.
    expect(wire.event(delta('s1', 'lovely.', 10, 1))).toBeNull()
    expect(wire.event(delta('s1', ' Go in May.', 17, 1))).toMatchObject({ payload: { text: ' Go in May.' } })
  })

  it.each(['cancelled', 'steered'])('keeps the reply going when a waiting message is %s, live and on replay', async (outcome) => {
    const start = { type: 'message.start', session_id: 's1', admission_id: 'first', execution_generation: 1, payload: { turn_id: 't1' } }
    const words = delta('s1', 'Casa', 0)
    const other = { type: 'message.complete', session_id: 's1', admission_id: 'other', payload: { admission_id: 'other', outcome, text: '' } }
    const h = hermes({
      'session.resume': { session_id: 's1', running: true, replay_epoch: 'e1', last_sequence: 3 },
      'session.events.since': { events: [start, words, other] },
    })
    const wire = gatewayWire(h.send)
    wire.event(start)
    wire.event(words)
    expect(wire.event(other)).toBeNull()
    expect(wire.event(delta('s1', ' do Largo.', 4))).not.toBeNull()
    const end = { ...start, type: 'message.complete', payload: { status: 'complete', outcome: 'completed' } }
    expect(wire.event(end)).toEqual(end)
    await expect(gatewayWire(h.send).call('session.resume', { session_id: 's1' })).resolves.toMatchObject({ inflight: { assistant: 'Casa' } })
  })

  it('brings in only the reply under way, not one that went before it in the same turn', async () => {
    const h = hermes({
      'session.resume': { session_id: 's1', running: true, replay_epoch: 'e1', last_sequence: 5 },
      'session.events.since': {
        events: [
          { type: 'message.start', seq: 1, payload: { turn_id: 't1' } },
          { type: 'agent.step', seq: 2, payload: { iteration: 1 } },
          { ...delta('s1', 'Casa do Largo.', 0), seq: 3 },
          { type: 'agent.step', seq: 4, payload: { iteration: 1 } },
          { ...delta('s1', 'Booked', 14), seq: 5 },
        ],
      },
    })
    const wire = gatewayWire(h.send, { event: () => {} })
    const res = await wire.call<Params>('session.resume', { session_id: 's1' })
    expect(res).toMatchObject({ status: 'working', inflight: { assistant: 'Booked', streaming: true } })
    expect(wire.event(delta('s1', ' for two.', 20))).toMatchObject({ payload: { text: ' for two.' } })
  })

  it('holds the rest of a part whose start Hermes no longer has, until the reply ends whole', async () => {
    const h = hermes({
      'session.resume': { session_id: 's1', running: true, replay_epoch: 'e1', last_sequence: 900 },
      'session.events.since': { snapshot_required: true },
    })
    const wire = gatewayWire(h.send)
    const res = await wire.call<Params>('session.resume', { session_id: 's1' })
    expect(res).toMatchObject({ status: 'working' })
    expect(res).not.toHaveProperty('inflight')
    expect(wire.event(delta('s1', 'the middle of it', 4000))).toBeNull()
    const done = { type: 'message.complete', session_id: 's1', payload: { text: 'All of it.', status: 'complete' } }
    expect(wire.event(done)).toEqual(done)
  })

  it('keeps the place of a page already following the reply (a redial replays the rest)', async () => {
    const h = hermes({
      'session.resume': { session_id: 's1', running: true, replay_epoch: 'e1' },
      'session.events.since': { events: [delta('s1', 'Hello there, friend.', 0)] },
    })
    const wire = gatewayWire(h.send)
    expect(wire.event(delta('s1', 'Hello', 0))).not.toBeNull()
    await wire.call('session.resume', { session_id: 's1' })
    // The replay brings what this page missed while it was off, once.
    expect(wire.event(delta('s1', ' there,', 5))).toMatchObject({ payload: { text: ' there,' } })
    expect(wire.event(delta('s1', ' there,', 5))).toBeNull()
    expect(wire.event(delta('s1', ', friend.', 11))).toMatchObject({ payload: { text: ' friend.' } })
  })
})

describe('a chat of another agent', () => {
  it('names that agent with every call about it', async () => {
    const h = hermes({ 'session.resume': { session_id: 's1', running: false } })
    const wire = gatewayWire(h.send)
    await wire.call('session.resume', { session_id: 's1', profile: 'atlas' })
    await wire.call('session.interrupt', { session_id: 's1' })
    await wire.call('prompt.submit', { session_id: 's1', text: 'Hi' })
    // A plugin's own call about the chat too, and an app card's in it.
    await wire.call('plugin.murmur-voice.spoken', { session_id: 's1', you: 'Hi', voice: 'Hello' })
    await wire.call('connectors.connect', { owner: { type: 'session', session_id: 's1' }, connectors: ['slack'] })
    await wire.call('connection.respond', { owner: { type: 'session', session_id: 's1' }, op_id: 'op', result: { settled_by: 'continue' } })
    await wire.call('connection.sign_in', { owner: { type: 'session', session_id: 's1' }, op_id: 'op', name: 'linear' })
    // Calling back a helper it sent off.
    await wire.call('subagent.interrupt', { session_id: 's1', subagent_id: 'h1' })
    for (const [method, params] of h.calls) expect([method, params.profile]).toEqual([method, 'atlas'])
    expect(h.asked('plugin.murmur-voice.spoken')).toEqual([{ session_id: 's1', you: 'Hi', voice: 'Hello', profile: 'atlas' }])
  })
})

describe('what’s going on right now', () => {
  const live: Record<string, Params[]> = { default: [{ id: 'd1', status: 'idle' }], atlas: [{ id: 'a1', status: 'waiting' }] }
  const agents = { profiles: [{ name: 'default', is_default: true }, { name: 'atlas', is_default: false }] }
  const owned = (profile: string) => live[profile].map(row => ({ ...row, profile }))

  it('is every agent’s, each of which a gateway Hermes lists on its own, and a chat in it is then asked of its agent', async () => {
    const h = hermes({ 'profiles.list': agents, 'session.active_list': (p: Params) => ({ sessions: live[String(p.profile)] ?? [] }) })
    const wire = gatewayWire(h.send)
    expect(await wire.call('session.active_list')).toEqual({ sessions: [...owned('default'), ...owned('atlas')] })
    await wire.call('session.events.since', { session_id: 'a1', last_seen: 0 })
    expect(h.asked('session.events.since')).toEqual([{ session_id: 'a1', last_seen: 0, profile: 'atlas' }])
    // One agent's own, as asked.
    expect(await wire.call('session.active_list', { profile: 'atlas' })).toEqual({ sessions: owned('atlas') })
  })

  it('asks for the agents again only after a while, and still lists what it can when an agent doesn’t answer', async () => {
    vi.useFakeTimers()
    try {
      const h = hermes({
        'profiles.list': agents,
        'session.active_list': (p: Params) => (p.profile === 'atlas' ? new Error('gone') : { sessions: live.default }),
      })
      const wire = gatewayWire(h.send)
      expect(await wire.call('session.active_list')).toEqual({ partial: true, missing: ['atlas'], sessions: owned('default') })
      await wire.call('session.active_list')
      expect(h.asked('profiles.list')).toHaveLength(1)
      vi.advanceTimersByTime(11_000)
      await wire.call('session.active_list')
      expect(h.asked('profiles.list')).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps an incomplete answer even with rows, and sends only the named agents to their gateways', async () => {
    const h = hermes({
      'session.active_list': (p: Params) => p.profile === 'atlas' ? { partial: true, sessions: live.atlas } : {},
    })
    const wire = gatewayWire(h.send)
    expect(await wire.call('session.active_list', { profiles: ['atlas', 'ada'] })).toEqual({
      partial: true, missing: ['atlas', 'ada'], sessions: owned('atlas'),
    })
    expect(h.calls).toEqual([['session.active_list', { profile: 'atlas' }], ['session.active_list', { profile: 'ada' }]])
  })

  it('is the agent it’s asked of when the agents can’t be had', async () => {
    const h = hermes({ 'profiles.list': new Error('busy'), 'session.active_list': { sessions: live.default } })
    expect(await gatewayWire(h.send).call('session.active_list')).toEqual({ sessions: live.default, partial: true })
    expect(h.asked('session.active_list')).toEqual([{}])
  })
})

describe('a change to an agent’s apps', () => {
  /** A gateway Hermes: what it says of each chat it's told to move, and of the agent's own reload. */
  function told(chats: Answer | Answer[] = { session: 'applied' }, agent: Answer = { status: 'reloaded' }) {
    const settings: { version?: number; running?: boolean } = {}
    const h = hermes({
      'session.resume': (p: Params) => ({ session_id: p.session_id, running: !!settings.running, subscription_id: `sub-${p.session_id}` }),
      'config.get': (p: Params) => (p.key === 'mtime' ? { mtime: settings.version, mcp_rev: `had-${p.session_id}` } : {}),
      chats,
      agent,
      'reload.mcp': (p: Params) => h.send(p.session_id ? 'chats' : 'agent', p),
    })
    const said: Record<string, string> = { chats: 'moved', 'prompt.submit': 'sent' }
    /** Which chats were moved, and which were sent a message, in order, since it was last asked. */
    const happened = () => h.calls.splice(0).flatMap(([method, p]) => (said[method] ? `${said[method]} ${p.session_id}` : []))
    return { ...h, settings, happened, wire: gatewayWire(h.send) }
  }
  type Wire = ReturnType<typeof told>['wire']
  const open = async (wire: Wire, ...ids: string[]) => {
    for (const id of ids) await wire.call('session.resume', { session_id: id, profile: id[0] === 'a' ? 'atlas' : 'default' })
  }
  const send = (wire: Wire, session_id: string) => wire.call('prompt.submit', { session_id, text: 'Now make the menu' })
  const reload = { confirm: true, profile: 'atlas' }

  it('reaches the agent’s chats open here too, which a gateway Hermes otherwise moves on only when next opened', async () => {
    const { wire, asked } = told()
    await open(wire, 'a1', 'a2', 'd1')
    await wire.call('session.close', { session_id: 'a2' })
    expect(await wire.call('reload.mcp', reload)).toEqual({ status: 'reloaded' })
    // (Told which apps the chat has, Hermes doesn't wait for one that's down.)
    expect(asked('reload.mcp')).toEqual([reload, { ...reload, session_id: 'a1', rev: 'had-a1' }])
  })

  it('takes an agent unnamed as the main one, and a chat named as only that chat', async () => {
    const { wire, asked, happened } = told([new Error('no'), { session: 'applied' }])
    await open(wire, 'd1', 'd2')
    await wire.call('reload.mcp', { confirm: true })
    // (One chat that can't be moved now doesn't keep the others from it.)
    expect(happened()).toEqual(['moved d1', 'moved d2'])
    await wire.call('reload.mcp', { confirm: true, session_id: 'd2' })
    expect(asked('reload.mcp')).toEqual([{ confirm: true, session_id: 'd2', profile: 'default' }])
  })

  it('reaches them when Hermes says it couldn’t connect too, as it does of an app it tried before you had signed in', async () => {
    const { wire, happened } = told(undefined, refusal('mcp_servers_unavailable', { detail: 'did not connect: canva' }))
    await open(wire, 'a1')
    await expect(wire.call('reload.mcp', reload)).rejects.toMatchObject({ reason: 'mcp_servers_unavailable' })
    expect(happened()).toEqual(['moved a1'])
  })

  it('reaches one that was mid-reply, or couldn’t be told, before its next message goes', async () => {
    const { wire, happened } = told([{ session: 'busy' }, new Error('no'), { session: 'applied' }])
    await open(wire, 'a1')
    await wire.call('reload.mcp', reload)
    expect(happened()).toEqual(['moved a1'])
    for (let i = 0; i < 3; i++) await send(wire, 'a1')
    expect(happened()).toEqual(['moved a1', 'sent a1', 'moved a1', 'sent a1', 'sent a1'])
  })

  it('reaches one that’s mid-reply as it’s opened before its next message goes', async () => {
    const { wire, settings, happened } = told()
    settings.running = true
    await open(wire, 'a1')
    expect(happened()).toEqual([])
    for (let i = 0; i < 2; i++) await send(wire, 'a1')
    expect(happened()).toEqual(['moved a1', 'sent a1', 'sent a1'])
  })

  it('reaches one the connection dropped from as it’s opened again, which is nothing new to Hermes', async () => {
    const { wire, happened } = told()
    await open(wire, 'a1')
    wire.dropped()
    await wire.call('reload.mcp', reload)
    expect(happened()).toEqual([])
    await open(wire, 'a1', 'a2')
    await send(wire, 'a1')
    expect(happened()).toEqual(['moved a1', 'sent a1'])
  })

  it('made elsewhere reaches a chat open here once you’re back, and none costs one look at its agent’s settings', async () => {
    const { wire, settings, asked, happened } = told()
    await open(wire, 'a1')
    const backAndSend = async (version: number) => {
      settings.version = version
      wire.back()
      for (let i = 0; i < 2; i++) await send(wire, 'a1')
      return { looks: asked('config.get').filter((p) => p.key === 'mtime').length, happened: happened() }
    }
    await backAndSend(1)
    expect(await backAndSend(1)).toEqual({ looks: 1, happened: ['sent a1', 'sent a1'] })
    expect(await backAndSend(2)).toEqual({ looks: 1, happened: ['moved a1', 'sent a1', 'sent a1'] })
  })
})

describe('sending', () => {
  it('sends the words with a fresh submission, one card for several questions, and the pictures put up for it', async () => {
    const h = hermes({ 'image.attach_bytes': { path: '/att/a.jpg' } })
    const wire = gatewayWire(h.send)
    await wire.call('image.attach_bytes', { session_id: 's1', data: 'AAA', name: 'a.jpg' })
    const res = await wire.call<Params>('prompt.submit', { session_id: 's1', text: 'What’s this?', queued: true, surface: 'murmur' })
    const [submit] = h.asked('prompt.submit')
    expect(submit).toMatchObject({
      session_id: 's1',
      text: 'What’s this?',
      clarify_batch: true,
      queued: true,
      surface: 'murmur',
      attachments: [{ path: '/att/a.jpg', mime: 'image/jpeg' }],
    })
    expect(submit.submission_id).toMatch(/^[0-9a-f-]{36}$/)
    // Said back: the turn's end names the message it answered by it.
    expect(res.submission_id).toBe(submit.submission_id)
    // Sent with that message: the next one goes without.
    await wire.call('prompt.submit', { session_id: 's1', text: 'And this?' })
    expect(h.asked('prompt.submit')[1]).not.toHaveProperty('attachments')
  })

  it('sends your words apart from what Murmur added, which the agent reads with them', async () => {
    const h = hermes({ 'image.attach_bytes': { path: '/att/a.jpg' } })
    const wire = gatewayWire(h.send)
    const whole = { text: 'Remind me at 7\n\n--- From Murmur ---\nThis chat is in Murmur.\n--- End from Murmur ---', words: 'Remind me at 7' }
    await wire.call('prompt.submit', { session_id: 's1', ...whole })
    // Nothing was added, or nobody said which words are yours: there's one text.
    await wire.call('prompt.submit', { session_id: 's1', text: 'Tea', words: 'Tea' })
    await wire.call('prompt.submit', { session_id: 's1', text: whole.text })
    // With a picture it goes as one: what Hermes writes of it for a model that can't see is put in `text`.
    await wire.call('image.attach_bytes', { session_id: 's1', data: 'AAA', name: 'a.jpg' })
    await wire.call('prompt.submit', { session_id: 's1', ...whole })
    const [apart, ...one] = h.asked('prompt.submit')
    expect(apart).toMatchObject({ text: whole.words, api_text: whole.text })
    expect(one.map((p) => p.text)).toEqual(['Tea', whole.text, whole.text])
    for (const p of one) expect(p).not.toHaveProperty('api_text')
    for (const p of [apart, ...one]) expect(p).not.toHaveProperty('words')
  })

  it('keeps the pictures for another try when a send fails', async () => {
    const h = hermes({ 'image.attach_bytes': { path: '/att/a.png' }, 'prompt.submit': [new Error('Lost connection to Hermes'), {}] })
    const wire = gatewayWire(h.send)
    await wire.call('image.attach_bytes', { session_id: 's1', data: 'AAA' })
    await expect(wire.call('prompt.submit', { session_id: 's1', text: 'Look' })).rejects.toThrow('Lost connection')
    await wire.call('prompt.submit', { session_id: 's1', text: 'Look' })
    expect(h.asked('prompt.submit')[1]).toMatchObject({ attachments: [{ path: '/att/a.png', mime: 'image/png' }] })
  })

  it('sends a message the connection went down with again once it’s back, under the same name', async () => {
    const h = hermes({ 'image.attach_bytes': { path: '/att/a.png' }, 'prompt.submit': [new Error('Lost connection to Hermes'), { status: 'queued' }] })
    let back!: () => void
    const again = vi.fn((e: unknown) => new Promise<boolean>((resolve) => (back = () => resolve((e as Error).message.startsWith('Lost')))))
    const wire = gatewayWire(h.send, { again })
    await wire.call('image.attach_bytes', { session_id: 's1', data: 'AAA' })
    const sending = wire.call<Params>('prompt.submit', { session_id: 's1', text: 'Look', submission_id: 'saved' })
    await vi.waitFor(() => expect(again).toHaveBeenCalledTimes(1))
    // Not until the connection is back.
    expect(h.asked('prompt.submit')).toHaveLength(1)
    back()
    const res = await sending
    const [first, second] = h.asked('prompt.submit')
    expect(first.submission_id).toBe('saved')
    // The same message, by the same name: Hermes takes it once, whether or not the first got there.
    expect(second).toEqual(first)
    expect(second).toMatchObject({ attachments: [{ path: '/att/a.png', mime: 'image/png' }] })
    expect(res).toMatchObject({ status: 'queued', submission_id: first.submission_id })
  })

  it('starts a new chat the connection went down with once it’s back, under the same request', async () => {
    const h = hermes({ 'session.create': [new Error('Lost connection to Hermes'), { session_id: 's9', stored_session_id: 's9' }] })
    const wire = gatewayWire(h.send, { again: async () => true })
    const res = await wire.call<Params>('session.create', { profile: 'atlas' })
    const [first, second] = h.asked('session.create')
    // Hermes makes one chat per request: the same chat, whether or not the first got there.
    expect(second).toEqual(first)
    expect(first.request_id).toEqual(expect.any(String))
    expect(res).toMatchObject({ stored_session_id: 's9' })
  })

  it('lets any other failure of a send stand, and asks again only once', async () => {
    const refused = refusal('busy')
    const h = hermes({ 'prompt.submit': [refused, new Error('Lost connection to Hermes'), new Error('Lost connection to Hermes'), {}] })
    const again = vi.fn(async (e: unknown) => (e as Error).message.startsWith('Lost'))
    const wire = gatewayWire(h.send, { again })
    await expect(wire.call('prompt.submit', { session_id: 's1', text: 'One' })).rejects.toThrow('busy')
    expect(h.asked('prompt.submit')).toHaveLength(1)
    await expect(wire.call('prompt.submit', { session_id: 's1', text: 'Two' })).rejects.toThrow('Lost connection')
    expect(h.asked('prompt.submit')).toHaveLength(3)
  })

  it('says a failed reply can be tried again when Hermes says the failure can', () => {
    const wire = gatewayWire(hermes({}).send)
    const failed = (retryable: boolean) =>
      wire.event({ type: 'message.complete', session_id: 's1', payload: { status: 'error', error_surface: { code: 'rate_limit', retryable } } })?.payload
    expect(failed(true)).toMatchObject({ recoverable: true })
    expect(failed(false)).toMatchObject({ recoverable: false })
  })

  it('takes a picture off only if it was waiting to go', async () => {
    const h = hermes({ 'image.attach_bytes': { path: '/att/a.png' } })
    const wire = gatewayWire(h.send)
    await wire.call('image.attach_bytes', { session_id: 's1', data: 'AAA' })
    expect(await wire.call('image.detach', { session_id: 's1', path: '/nowhere.png' })).toEqual({ detached: false })
    expect(await wire.call('image.detach', { session_id: 's1', path: '/att/a.png' })).toEqual({ detached: true })
    await wire.call('prompt.submit', { session_id: 's1', text: 'Look' })
    expect(h.asked('prompt.submit')[0]).not.toHaveProperty('attachments')
  })

  it('rewinds to before a message, then sends the edit', async () => {
    const h = hermes({ 'session.info': { revision: 5, execution_generation: 2 }, 'session.mutate': { revision: 6 } })
    const wire = gatewayWire(h.send)
    await wire.call('prompt.submit', { session_id: 's1', text: 'Make it Porto', truncate_before_row_id: 41 })
    expect(h.calls.map(([m]) => m)).toEqual(['session.info', 'session.mutate', 'prompt.submit'])
    expect(h.asked('session.mutate')[0]).toMatchObject({
      operation: 'rewind',
      payload: { target_message_id: 41 },
      expected_revision: 5,
      expected_generation: 2,
    })
    expect(h.asked('prompt.submit')[0]).not.toHaveProperty('truncate_before_row_id')
  })

  it('says the chat was cut when the edit then doesn’t go', async () => {
    const h = hermes({ 'session.info': { revision: 5, execution_generation: 2 }, 'session.mutate': { revision: 6 }, 'prompt.submit': [new Error('Lost connection to Hermes'), new Error('Lost connection to Hermes')] })
    const wire = gatewayWire(h.send)
    await expect(wire.call('prompt.submit', { session_id: 's1', text: 'Make it Porto', truncate_before_row_id: 41 })).rejects.toMatchObject({ rewound: true })
    // (A message of its own that doesn't go cut nothing.)
    await expect(wire.call('prompt.submit', { session_id: 's1', text: 'Hi' })).rejects.not.toHaveProperty('rewound')
  })
})

describe('changes made against a version of the chat', () => {
  it('reads where the chat is now and tries once more when another device got there first', async () => {
    const h = hermes({
      'session.info': { revision: 1, execution_generation: 1 },
      'session.mutate': [refusal('stale_generation', { revision: 4, execution_generation: 3 }), { revision: 5 }],
    })
    const wire = gatewayWire(h.send)
    await wire.rewind('s1', 9)
    const [first, second] = h.asked('session.mutate')
    expect([first.expected_revision, first.expected_generation]).toEqual([1, 1])
    expect([second.expected_revision, second.expected_generation]).toEqual([4, 3])
    expect(second.request_id).not.toBe(first.request_id)
  })

  it('stops the reply under way, and no other', async () => {
    const h = hermes({ 'session.resume': { session_id: 's1', running: true, revision: 2, execution_generation: 7 } })
    const wire = gatewayWire(h.send)
    await wire.call('session.resume', { session_id: 's1' })
    wire.event({ type: 'message.start', session_id: 's1', execution_generation: 8, payload: {} })
    await wire.call('session.interrupt', { session_id: 's1' })
    expect(h.asked('session.interrupt')).toEqual([{ session_id: 's1', execution_generation: 8 }])
  })

  it('says a steer the reply turned away was turned away, as the dashboard does, so the words go as a message', async () => {
    for (const answer of [{ status: 'rejected', delivered: false }, { status: 'queued', delivered: false }, refusal('execution_not_ready'), refusal('unsupported_control'), [refusal('stale_generation'), refusal('stale_generation')]]) {
      const h = hermes({ 'session.info': { revision: 1, execution_generation: 1 }, 'session.steer': answer })
      const wire = gatewayWire(h.send)
      await expect(wire.call('session.steer', { session_id: 's1', text: 'Shorter' })).resolves.toMatchObject({ status: 'rejected' })
    }
  })

  it('does not promise a rejected correction was never delivered without confirmation', async () => {
    const h = hermes({ 'session.steer': { status: 'rejected' } })
    await expect(gatewayWire(h.send).call('session.steer', { session_id: 's1', text: 'Shorter' })).resolves.toMatchObject({ status: 'unknown' })
    expect(h.asked('session.steer')).toHaveLength(1)
  })

  it.each(['late', 'end first', 'partial', 'another question', 'another reply', 'dropped', 'redirect'])(
    'only sends a rejected nudge on to the next reply when the whole saved turn rules it out (%s)', async (when) => {
      const method = when === 'redirect' ? 'session.redirect' : 'session.steer'
      let answer!: () => void
      const h = hermes({
        'session.info': { revision: 2, execution_generation: 7 },
        [method]: () => new Promise((resolve) => {
          answer = () => resolve({ status: 'rejected', text: 'Shorter', execution_generation: 7, authority_epoch: 1 })
        }),
      })
      const wire = gatewayWire(h.send)
      wire.event({ type: 'message.start', session_id: 's1', execution_generation: 7, payload: {} })
      wire.event(delta('s1', 'Done', 0))
      const result = wire.call(method, { session_id: 's1', text: 'Shorter' })
      await vi.waitFor(() => expect(answer).toBeDefined())
      if (when !== 'end first') {
        answer()
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
      if (when === 'dropped') wire.dropped()
      wire.event({
        type: 'message.complete', session_id: 's1', execution_generation: when === 'another reply' ? 8 : 7,
        payload: {
          status: 'complete', text: 'Done',
          persisted_turn: {
            complete: when !== 'partial', user_row_id: 11, user_row_ids: when === 'another question' ? [11, 12] : [11],
            final_assistant_row_id: 13,
          },
        },
      })
      if (when === 'end first') answer()
      await expect(result).resolves.toMatchObject(when === 'late' || when === 'end first'
        ? { status: 'rejected', delivered: false }
        : { status: 'unknown' })
      expect(h.asked(method)).toHaveLength(1)
    },
  )

  it('leaves a rejected nudge for a history check if the end never arrives', async () => {
    const h = hermes({
      'session.info': { revision: 1, execution_generation: 7 },
      'session.steer': { status: 'rejected', text: 'Shorter', execution_generation: 7, authority_epoch: 1 },
    })
    vi.useFakeTimers()
    try {
      const result = gatewayWire(h.send).call('session.steer', { session_id: 's1', text: 'Shorter' })
      await vi.advanceTimersByTimeAsync(5000)
      await expect(result).resolves.toMatchObject({ status: 'unknown' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('reads a chat that’s gone, not open here, or busy, in the codes Murmur has always read', async () => {
    const h = hermes({
      'session.stats': [
        refusal('not_found'),
        refusal('permission_denied', { field: 'subscription', detail: 'resume required' }),
        refusal('session_busy'),
        refusal('invalid_params'),
        refusal('permission_denied', { field: 'scope' }),
      ],
    })
    const wire = gatewayWire(h.send)
    await expect(wire.call('session.usage', { session_id: 's1' })).rejects.toMatchObject({ code: 4001 })
    await expect(wire.call('session.usage', { session_id: 's1' })).rejects.toMatchObject({ code: 4001 })
    await expect(wire.call('session.usage', { session_id: 's1' })).rejects.toMatchObject({ code: 4009 })
    await expect(wire.call('session.usage', { session_id: 's1' })).rejects.toMatchObject({ code: 4000 })
    await expect(wire.call('session.usage', { session_id: 's1' })).rejects.toMatchObject({ code: 4000 })
  })
})

describe('picking a chat’s model', () => {
  it('asks the gateway to change it, and confirms a pricey one with the token it gave', async () => {
    const h = hermes({
      'session.info': { revision: 1, execution_generation: 0 },
      'session.mutate': [{ confirm_required: true, confirm: 'tok-1', confirm_message: 'That one costs more' }, { revision: 2, model: 'big' }],
    })
    const wire = gatewayWire(h.send)
    const first = await wire.call<Params>('config.set', { session_id: 's1', key: 'model', value: 'big --provider openrouter --session' })
    expect(first).toEqual({ confirm_required: true, message: 'That one costs more' })
    const second = await wire.call('config.set', { session_id: 's1', key: 'model', value: 'big --provider openrouter --session', confirm_expensive_model: true })
    expect(second).toMatchObject({ value: 'big', confirm_required: false })
    const [ask, confirmed] = h.asked('session.mutate')
    expect(ask).toMatchObject({ operation: 'model', payload: { model: 'big', provider: 'openrouter' } })
    expect(ask.payload).not.toHaveProperty('confirm')
    expect(confirmed).toMatchObject({ operation: 'model', payload: { model: 'big', provider: 'openrouter', confirm: 'tok-1' } })
  })

  it('turns asking for permission off for the chat in the gateway’s words', async () => {
    const h = hermes({ 'config.set': { key: 'yolo', value: '1' } })
    const wire = gatewayWire(h.send)
    expect(await wire.call('config.set', { session_id: 's1', key: 'yolo', value: '1', scope: 'session' })).toEqual({ key: 'yolo', value: '1' })
    expect(h.asked('config.set')).toEqual([{ session_id: 's1', key: 'yolo', value: '1' }])
  })
})

describe('asking first', () => {
  /** A gateway Hermes whose agent asks (or doesn't, everywhere), and what the wire said by itself. */
  function asking(mode = 'manual', yolo = false) {
    const h = hermes({
      'session.resume': { session_id: 's1', running: false, subscription_id: 'sub', info: { yolo, model: 'm' } },
      'session.create': { session_id: 's2', subscription_id: 'sub2', info: { yolo: false } },
      'config.get': (p: Params) => (p.key === 'approvals.mode' ? { value: mode } : { key: 'yolo', value: '1' }),
      'config.set': (p: Params) => ({ key: 'yolo', value: p.value === 'on' ? '1' : '0', scope: p.scope ?? 'session' }),
    })
    const told: { session_id?: string; payload?: Params }[] = []
    const wire = gatewayWire(h.send, { event: (ev) => void told.push(ev as never) })
    return { h, wire, told, settled: () => new Promise((r) => setTimeout(r, 0)) }
  }

  it('says where an opened chat stands, as the dashboard did, then says it again once it’s been taken in', async () => {
    const { h, wire, told, settled } = asking()
    const res = await wire.call<{ info: Params }>('session.resume', { session_id: 's1' })
    expect(res.info).toEqual({ yolo: false, model: 'm', approval_mode: 'manual' })
    expect(h.asked('config.get')).toEqual([{ key: 'approvals.mode' }])
    await settled()
    expect(told).toEqual([{ type: 'session.info', session_id: 's1', payload: { yolo: false, approval_mode: 'manual' } }])
  })

  it('says asking is off everywhere when it’s off for all of the agent, whatever the chat’s own switch', async () => {
    const { wire } = asking('off')
    expect((await wire.call<{ info: Params }>('session.create', { profile: 'atlas' })).info).toEqual({ yolo: true, approval_mode: 'off' })
  })

  it('says the chat’s switch thrown before its answer comes back, in the gateway’s words', async () => {
    const { h, wire, told, settled } = asking()
    await wire.call('session.resume', { session_id: 's1' })
    await settled()
    told.length = 0
    expect(await wire.call('config.set', { session_id: 's1', key: 'yolo', value: 'on', scope: 'session' })).toMatchObject({ value: '1' })
    expect(h.asked('config.set')).toEqual([{ session_id: 's1', key: 'yolo', value: 'on' }])
    expect(told).toEqual([{ type: 'session.info', session_id: 's1', payload: { yolo: true, approval_mode: 'manual' } }])
  })

  it('says all of the agent’s open chats stop asking when it’s switched for all of it, and keeps saying so', async () => {
    const { h, wire, told, settled } = asking()
    await wire.call('session.resume', { session_id: 's1' })
    await wire.call('session.create', {})
    await settled()
    told.length = 0
    await wire.call('config.set', { session_id: 's1', key: 'yolo', value: 'on', scope: 'global' })
    expect(h.asked('config.set')).toEqual([{ session_id: 's1', key: 'yolo', value: 'on', scope: 'global' }])
    expect(told.map((e) => [e.session_id, e.payload])).toEqual([
      ['s1', { yolo: true, approval_mode: 'off' }],
      ['s2', { yolo: true, approval_mode: 'off' }],
    ])
    // A chat's own switch can't undo it, and the gateway's own news of the chat says it too.
    told.length = 0
    await wire.call('config.set', { session_id: 's1', key: 'yolo', value: 'off', scope: 'session' })
    expect(told.at(-1)?.payload).toEqual({ yolo: true, approval_mode: 'off' })
    expect(wire.event({ type: 'session.info', session_id: 's2', payload: { yolo: false, title: 'Trip' } })).toEqual({
      type: 'session.info',
      session_id: 's2',
      payload: { yolo: true, approval_mode: 'off', title: 'Trip' },
    })
  })

  it('reads a chat’s switch again when the gateway says the chat changed, and says so if another device threw it', async () => {
    const { h, wire, told, settled } = asking()
    await wire.call('session.resume', { session_id: 's1' })
    await settled()
    told.length = 0
    wire.event({ type: 'sessions.changed', payload: { changes: [{ session_ids: ['s1', 'not-open-here'] }] } })
    await new Promise((r) => setTimeout(r, 0))
    expect(h.asked('config.get').filter((p) => p.key === 'yolo')).toEqual([{ session_id: 's1', key: 'yolo' }])
    expect(told).toEqual([{ type: 'session.info', session_id: 's1', payload: { yolo: true, approval_mode: 'manual' } }])
  })
})

describe('the agent’s questions', () => {
  it('arrive as the requests Murmur answers, and the answers go back by id', async () => {
    const h = hermes()
    const prompts: Prompt[] = []
    const wire = gatewayWire(h.send, { prompt: (p) => prompts.push(p) })
    const approval = {
      type: 'approval.request',
      session_id: 's1',
      payload: { kind: 'approval', prompt_id: 'p1', execution_generation: 4, command: 'rm -r old', description: 'Delete the old folder', choices: ['once', 'deny'], timeout_s: 300 },
    }
    expect(wire.event(approval)).toBeNull()
    expect(prompts[0]).toMatchObject({ id: 'p1', method: 'approval', replayed: false, params: { session_id: 's1', request_id: 'p1', command: 'rm -r old' } })
    await prompts[0].respond({ choice: 'once' })
    expect(h.asked('approval.respond')).toEqual([{ session_id: 's1', prompt_id: 'p1', execution_generation: 4, choice: 'once' }])

    wire.event({ type: 'clarify.request', session_id: 's1', payload: { kind: 'clarify', prompt_id: 'p2', execution_generation: 4, question: 'Which?', choices: ['A', 'B'], multi_select: true } })
    await prompts[1].respond({ answers: { q0: ['A', 'B'] } })
    expect(h.asked('clarify.respond')).toEqual([{ session_id: 's1', prompt_id: 'p2', execution_generation: 4, answer: 'A, B' }])
  })

  it('brings back those still waiting when a chat is opened, as brought back, and lists all that wait', async () => {
    const h = hermes({
      'session.resume': [
        {
          session_id: 's1',
          running: true,
          prompts: [{ kind: 'approval', prompt_id: 'p1', execution_generation: 2, command: 'ls', choices: ['once', 'deny'] }],
          open_requests: [{ id: 'srq-1', method: 'secret', params: { session_id: 's1' } }],
        },
        { session_id: 's1', running: false, prompts: [] },
      ],
    })
    const prompts: Prompt[] = []
    const wire = gatewayWire(h.send, { prompt: (p) => prompts.push(p) })
    const listed = async () => (await wire.call<{ open_requests: { id: string }[] }>('session.resume', { session_id: 's1' })).open_requests.map((r) => r.id)
    expect(await listed()).toEqual(['srq-1', 'p1'])
    expect(prompts).toMatchObject([{ id: 'p1', replayed: true }])
    expect(await listed()).toEqual([])
  })

  it('come with what would change in a file, when they’re asked and when they’re brought back', async () => {
    const file_diff = { path: '/opt/data/SOUL.md', partial: false, diff: '@@ -1 +1 @@\n-You are calm.\n+You are cheerful.' }
    const edit = { kind: 'approval', prompt_id: 'p1', execution_generation: 2, command: `patch (replace) ${file_diff.path}\n${file_diff.diff}`, choices: ['once', 'deny'], file_diff }
    const prompts: Prompt[] = []
    const wire = gatewayWire(hermes({ 'session.resume': { session_id: 's1', running: true, prompts: [edit] } }).send, { prompt: (p) => prompts.push(p) })
    wire.event({ type: 'approval.request', session_id: 's1', payload: edit })
    await wire.call('session.resume', { session_id: 's1' })
    expect(prompts).toMatchObject([{ replayed: false, params: { file_diff } }, { replayed: true, params: { file_diff } }])
  })

  it('go when settled: lapsed past their wait, otherwise answered on another device', () => {
    vi.useFakeTimers()
    try {
      const wire = gatewayWire(hermes().send, { prompt: () => {} })
      const ask = (prompt_id: string) =>
        wire.event({ type: 'clarify.request', session_id: 's1', payload: { kind: 'clarify', prompt_id, execution_generation: 1, question: '?', timeout_s: 60 } })
      const settled = (prompt_id: string) => wire.event({ type: 'clarify.settled', session_id: 's1', payload: { prompt_id, execution_generation: 1 } })
      ask('early')
      ask('late')
      expect(settled('early')).toEqual({ type: 'request.cancel', session_id: 's1', payload: { id: 'early', method: 'clarify', reason: 'settled' } })
      vi.advanceTimersByTime(60_000)
      expect(settled('late')).toEqual({ type: 'request.cancel', session_id: 's1', payload: { id: 'late', method: 'clarify', reason: 'timeout' } })
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('what the gateway has no word for', () => {
  it('says so as a missing method, so Murmur takes its other way', async () => {
    const wire = gatewayWire(hermes().send)
    for (const method of ['session.undo', 'session.branch_stored'])
      await expect(wire.call(method, { session_id: 's1' })).rejects.toMatchObject({ code: -32601 })
  })

  it('closes a chat for this connection only, with the subscription it opened', async () => {
    const h = hermes({ 'session.resume': { session_id: 's1', running: false, subscription_id: 'sub-1' } })
    const wire = gatewayWire(h.send)
    await wire.call('session.resume', { session_id: 's1' })
    await wire.call('session.close', { session_id: 's1' })
    expect(h.asked('session.detach')).toEqual([{ session_id: 's1', subscription_id: 'sub-1' }])
    // Once the socket drops there's nothing of this connection's left to close.
    await wire.call('session.resume', { session_id: 's1' })
    wire.dropped()
    await wire.call('session.close', { session_id: 's1' })
    expect(h.asked('session.detach')).toHaveLength(1)
  })

  it('reads a chat’s usage from its stats', async () => {
    const stats = { input_tokens: 10, prompt_tokens: 12, completion_tokens: 4, total_tokens: 16, context_length: 8000 }
    const h = hermes({ 'session.stats': stats })
    expect(await gatewayWire(h.send).call('session.usage', { session_id: 's1' })).toEqual({ ...stats, prompt: 12, completion: 4, total: 16 })
  })

  it('ends a reply Hermes goes on from, in the same turn, with what came in as it ended, and begins a turn after it', () => {
    const told: unknown[] = []
    const wire = gatewayWire(hermes().send, { event: (ev) => told.push(ev) })
    const step = (iteration: number) => wire.event({ type: 'agent.step', session_id: 's1', payload: { iteration } })
    wire.event({ type: 'message.start', session_id: 's1', payload: { turn_id: 't1' } })
    expect(step(1)).toMatchObject({ type: 'agent.step' })
    expect(wire.event(delta('s1', 'Casa do Largo.', 0))).not.toBeNull()
    expect(step(2)).toMatchObject({ type: 'agent.step' })
    expect(told).toEqual([])
    // A first step again: what came in as the reply ended (a nudge, a message sent elsewhere) is answered now.
    expect(step(1)).toMatchObject({ type: 'message.start', session_id: 's1', payload: { turn_id: 't1' } })
    expect(told).toEqual([{ type: 'message.complete', session_id: 's1', payload: { status: 'complete', continuing: true } }])
    // Its words go on where the reply's stopped.
    expect(wire.event(delta('s1', 'Booked.', 14))).toMatchObject({ payload: { text: 'Booked.' } })
    // A turn of its own starts afresh.
    wire.event({ type: 'message.complete', session_id: 's1', payload: { text: 'Booked.', status: 'complete' } })
    wire.event({ type: 'message.start', session_id: 's1', payload: { turn_id: 't2' } })
    expect(step(1)).toMatchObject({ type: 'agent.step' })
    expect(told).toHaveLength(1)
  })

  it('makes a step’s result readable when Hermes sends it as text', () => {
    const wire = gatewayWire(hermes().send)
    expect(wire.event({ type: 'tool.complete', session_id: 's1', payload: { result: '{"ok":true}' } })).toMatchObject({ payload: { result: { ok: true } } })
  })
})

describe('changing course', () => {
  it('names the right agent and reply, never repeating a change on a newer reply', async () => {
    const h = hermes({
      'session.resume': { session_id: 's1', running: true, revision: 2, execution_generation: 7 },
      'session.redirect': refusal('stale_generation', { execution_generation: 8 }),
    })
    const wire = gatewayWire(h.send)
    await wire.call('session.resume', { session_id: 's1', profile: 'scout' })
    await expect(wire.call('session.redirect', { session_id: 's1', text: 'Dinner' })).resolves.toMatchObject({ status: 'rejected' })
    expect(h.asked('session.redirect')).toEqual([{ profile: 'scout', session_id: 's1', execution_generation: 7, text: 'Dinner' }])
  })

  it('distinguishes a definite miss from an uncertain refusal', async () => {
    const h = hermes({ 'session.redirect': [{ status: 'rejected' }, { status: 'rejected', delivered: false }] })
    const wire = gatewayWire(h.send)
    const change = () => wire.call('session.redirect', { session_id: 's1', text: 'Dinner' })
    await expect(change()).resolves.toMatchObject({ status: 'unknown', refused: true })
    await expect(change()).resolves.toMatchObject({ status: 'rejected' })
  })
})

it('takes the generation only from the matching approval, even when the pending list omits it', async () => {
  const h = hermes({
    'approval.pending': { approvals: [{ request_id: 'a', command: 'ls', choices: ['once', 'deny'] }] },
    'session.events.since': [
      { replay_epoch: 'e', latest_seq: 19 },
      { events: [
        { type: 'approval.request', payload: { prompt_id: 'a', execution_generation: 5 } },
        { type: 'approval.request', payload: { prompt_id: 'b', execution_generation: 6 } },
      ] },
    ],
  })
  expect(await gatewayWire(h.send).call('session.events.since', { session_id: 's' })).toMatchObject({
    open_requests: [{ id: 'a', method: 'approval', params: { gateway: true, request_id: 'a', execution_generation: 5 } }],
  })
})

it.each([false, true])('preserves mixed question order on replay (approval first %s)', async (reverse) => {
  const events = [
    { type: 'clarify.request', payload: { prompt_id: 'one', question: 'Which colour?', multi_select: true } },
    { type: 'approval.request', payload: { prompt_id: 'two', execution_generation: 1, command: 'echo second' } },
  ]
  if (reverse) events.reverse()
  const { send } = hermes({
    'session.events.since': [{ replay_epoch: 'epoch', latest_seq: 2 }, { events }],
    'approval.pending': { approvals: [{ request_id: 'two' }] },
  })
  const result = await gatewayWire(send).call<{ open_requests: { id: string }[] }>('session.events.since', { session_id: 'c' })
  expect(result.open_requests.map((r) => r.id)).toEqual(events.map((e) => e.payload.prompt_id))
  expect(result.open_requests.find((r) => r.id === 'one')).toMatchObject({ params: { multi_select: true } })
})
