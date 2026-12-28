import { beforeEach, describe, expect, it, vi } from 'vitest'
import { asked, chatModel, emit, get, requests, rpc, untilThere } from './fake-hermes'
import { hueFor } from '@shared/hues.ts'
import type { Agent } from './agents'
import type { ServerRequest } from '@/hermes/gateway'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

// What's brought along when you go to sign in again (carry.ts), by what it is.
type Carrier = { take: () => unknown[]; bring: (things: unknown[]) => void }
const carriers = vi.hoisted(() => new Map<string, Carrier>())
vi.mock('./carry', () => ({ carries: (name: string, carrier: Carrier) => carriers.set(name, carrier), isCarried: () => false, notCarried: () => {} }))

// Who's who in a group that spans two servers. Every Hermes calls its first
// agent `default`, so an agent that joined from another one (Hermes seats it
// as a "peer") can carry the very name one of yours has. It's still its own.

const { foldGroups, newGroupChat, NewChatProblem, renameGroup, summarize, toGroup } = await import('./groups')

beforeEach(() => void chatModel.mockReturnValue('gateway'))

// As Hermes lists a room it hosts with an agent of another server in it (Hermes Desktop seats them so).
const elsewhere = {
  kind: 'peer',
  peer_id: 'inst-b',
  installation_id: 'inst-b',
  profile: 'default',
  capability_digest: 'f'.repeat(64),
}
const ours = {
  member_id: 'hermes',
  profile: 'default',
  handle: 'hermes',
  display_name: 'Nico',
  target: { kind: 'local', profile: 'default' },
}
const guest = { member_id: 'alice', profile: 'default', handle: 'alice', display_name: 'Alice', target: elsewhere }
const room = (members: (typeof ours)[], name = '', room_id = 'r1') => ({
  room_id,
  name,
  members,
  created_at: 1,
  updated_at: 1,
})
// Yours, and an agent of the other server's that its own Hermes calls the same.
const atlas = {
  member_id: 'atlas',
  profile: 'atlas',
  handle: 'atlas',
  display_name: 'Atlas',
  target: { kind: 'local', profile: 'atlas' },
}
const atlasThere = { ...atlas, target: { ...elsewhere, profile: 'atlas' } }
// The first agent of a third server.
const carol = {
  ...guest,
  member_id: 'carol',
  handle: 'carol',
  display_name: 'Carol',
  target: { ...elsewhere, peer_id: 'inst-c', installation_id: 'inst-c' },
}
const apart = (a: number, b: number) => 180 - Math.abs((Math.abs(a - b) % 360) - 180)

// Yours, in the very colour the guest would pick first.
const nico = { id: 'default', name: 'Nico', hue: hueFor('inst-b/default'), role: 'Plans our trips' } as Agent

describe('an agent from another server in a group', () => {
  it('goes by its own name and colour, not those of the agent of yours it shares a name with', () => {
    const [mine, theirs] = toGroup(room([ours, guest]), [nico]).members
    expect(mine).toMatchObject({ name: 'Nico', hue: nico.hue, role: 'Plans our trips' })
    expect(mine.guest).toBeUndefined()
    expect(theirs).toMatchObject({ id: 'alice', name: 'Alice', role: '', guest: true })
    // Not a neighbour of Nico's colour either: as far from it as the palette goes.
    expect(apart(theirs.hue, nico.hue)).toBeGreaterThan(120)
  })

  it('is never taken for one of yours, or another server’s, with the same name', () => {
    const chats = [
      room([ours, atlasThere], 'Trips', 'with-theirs'),
      room([ours, atlas], 'Trips', 'with-yours'),
      room([ours, guest], 'Trips', 'with-b'),
      room([ours, carol], 'Trips', 'with-c'),
    ].map((r) => summarize(r, [], [nico]))
    expect(foldGroups(chats).map((g) => g.id)).toEqual(['with-theirs', 'with-yours', 'with-b', 'with-c'])
  })

  it('is the same agent in every chat its group has', () => {
    const again = { ...guest, member_id: 'alice-2' }
    const chats = [room([ours, guest], 'Two homes', 'first'), room([ours, again], 'Two homes', 'second')]
    expect(foldGroups(chats.map((r) => summarize(r, [], [nico])))).toHaveLength(1)
  })

  it('names a group with no name of its own after both', () => {
    expect(toGroup(room([ours, guest]), [nico]).name).toBe('Nico & Alice')
  })

  it('goes by its handle when the room gave it no name', () => {
    const unnamed = { ...guest, handle: 'trip-planner', display_name: undefined } as unknown as typeof ours
    expect(toGroup(room([ours, unnamed]), [nico]).members[1].name).toBe('Trip Planner')
  })

  it('leaves your own agents as they are now, not as the room first wrote them down', () => {
    // Renamed since the group began: the group follows.
    const before = { ...ours, display_name: 'Hermes' }
    expect(toGroup(room([before, guest]), [nico]).members[0].name).toBe('Nico')
  })
})

describe('a new chat with a group that has an agent from another server', () => {
  it('says why it can’t bring that agent along, and makes nothing', async () => {
    const said = { ...room([ours, guest], 'Two homes'), latest_seq: 40 }
    rpc.mockImplementation(async (method) => (method === 'groups.list' ? { rooms: [said] } : {}))
    const tried = newGroupChat('r1')
    await expect(tried).rejects.toBeInstanceOf(NewChatProblem)
    await expect(tried).rejects.toThrow('A new chat can’t include Alice, who joined from another server.')
    expect(asked('groups.create')).toEqual([])
  })

  it('names every one of them, and their servers', async () => {
    const bob = {
      ...guest,
      member_id: 'bob',
      profile: 'bob',
      handle: 'bob',
      display_name: 'Bob',
      target: { ...elsewhere, profile: 'bob' },
    }
    const said = (members: (typeof ours)[]) => ({ ...room(members, 'Many homes'), latest_seq: 40 })
    rpc.mockImplementation(async (method) => (method === 'groups.list' ? { rooms: [said([ours, guest, bob])] } : {}))
    await expect(newGroupChat('r1')).rejects.toThrow(
      'A new chat can’t include Alice & Bob, who joined from another server.',
    )
    rpc.mockImplementation(async (method) => (method === 'groups.list' ? { rooms: [said([ours, guest, carol])] } : {}))
    await expect(newGroupChat('r1')).rejects.toThrow(
      'A new chat can’t include Alice & Carol, who joined from other servers.',
    )
  })
})

describe('a group that shares its name with another', () => {
  const lists = (...rooms: ReturnType<typeof room>[]) =>
    rpc.mockImplementation(async (method) => (method === 'groups.list' ? { rooms } : {}))

  it('renames itself alone, when the other has your agent where it has another server’s', async () => {
    lists(room([ours, atlasThere], 'Trips', 'theirs'), room([ours, atlas], 'Trips', 'yours'))
    await renameGroup('theirs', 'Holidays')
    expect(asked('groups.rename')).toEqual([expect.objectContaining({ room_id: 'theirs', name: 'Holidays' })])
  })

  it('renames itself alone, when the other has a guest from a third server', async () => {
    lists(room([ours, guest], 'Trips', 'with-b'), room([ours, carol], 'Trips', 'with-c'))
    await renameGroup('with-b', 'Holidays')
    expect(asked('groups.rename')).toEqual([expect.objectContaining({ room_id: 'with-b' })])
  })

  it('doesn’t open the other’s empty chat for a new one of its own', async () => {
    const said = { ...room([ours, guest], 'Trips', 'with-b'), latest_seq: 40 }
    const blank = { ...room([ours, carol], 'Trips', 'with-c'), latest_seq: 0 }
    rpc.mockImplementation(async (method) =>
      method === 'groups.list' ? { rooms: [said, blank] } : method === 'groups.log' ? { events: [] } : {},
    )
    await expect(newGroupChat('with-b')).rejects.toBeInstanceOf(NewChatProblem)
  })
})

describe('a member whose seat Murmur doesn’t know', () => {
  it('is taken for a guest, not for one of yours', () => {
    const odd = { ...guest, target: { kind: 'relay', profile: 'default' } } as unknown as typeof ours
    const [, theirs] = toGroup(room([ours, odd]), [nico]).members
    expect(theirs).toMatchObject({ name: 'Alice', guest: true })
  })
})

it('speaks as the agent it is, whatever the room calls its seat', async () => {
  const { useGroup, prefetchGroup, useGroupLive } = await import('./groups')
  const client = new QueryClient()
  client.setQueryData(['agents'], [nico])
  const two = room([ours, guest], 'Two homes', 'two-homes')
  client.setQueryData(['groups'], [two])
  let spoke: unknown[] = []
  function Chat() {
    spoke = useGroup('two-homes').items.map((i) => 'speaker' in i && i.speaker?.id)
    return null
  }
  const draw = () => renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Chat)))
  const said = (seq: number, id: string) => ({
    seq, event_id: `two-${seq}`, kind: 'message.member', actor: { kind: 'member', id }, payload: { text: 'Hello' }, created_at: seq,
  })
  rpc.mockImplementation(async (method) =>
    method === 'groups.state' ? { room: two } : method === 'groups.log' ? { events: [said(1, 'hermes'), said(2, 'alice')], cursor: 2 } : {})
  draw()
  prefetchGroup('two-homes')
  await vi.waitFor(() => expect(useGroupLive.getState().rooms['two-homes']?.loaded).toBe(true))
  // A still drawing sees a store as it began.
  Object.assign(useGroupLive.getInitialState().rooms, useGroupLive.getState().rooms)
  draw()
  // Its face, its voice and its browser all go by this.
  expect(spoke).toEqual(['default', 'inst-b/default'])
  client.clear()
})

it('doesn’t hear an agent that has nothing to say, though Hermes ends its turn with a warning', async () => {
  const { useGroup, prefetchGroup, useGroupLive } = await import('./groups')
  const client = new QueryClient()
  client.setQueryData(['agents'], [nico])
  const tea = room([ours], 'Tea', 'tea')
  client.setQueryData(['groups'], [tea])
  const seen = () => {
    let items: string[] = []
    function Chat() {
      items = useGroup('tea').items.map((i) => (i.kind === 'assistant' ? i.text : i.kind))
      return null
    }
    // A still drawing sees a store as it began.
    Object.assign(useGroupLive.getInitialState().rooms, useGroupLive.getState().rooms)
    renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Chat)))
    return items
  }
  const wrote = (seq: number, kind: string, id: string, text: string) => ({ seq, event_id: `tea-${seq}`, kind, actor: { kind, id }, payload: { text }, created_at: seq })
  const log = [wrote(1, 'message.user', 'you', 'Tea?')]
  rpc.mockImplementation(async (method) => {
    if (method === 'groups.state') return { room: tea, driver_status: { working: log.length < 2 } }
    if (method === 'groups.log') return { events: log, cursor: log.length }
    if (method === 'session.list') return { sessions: [{ id: 'copy', title: 'Group: tea' }] }
    return method === 'session.resume' ? { session_id: 'tea-rt' } : {}
  })
  prefetchGroup('tea')
  await vi.waitFor(() => expect(asked('session.resume')).toHaveLength(1))
  await new Promise((settle) => setTimeout(settle))
  const says = (type: string, text = '') => emit(type, { text }, 'tea-rt')
  says('message.start')
  says('message.delta', 'NO_')
  expect(seen()).toEqual(['user', 'thinking'])
  says('message.delta', 'REPLY')
  expect(seen()).toEqual(['user', 'thinking'])
  // Its turn is over, and a moment later the room's log has it.
  log.push(wrote(2, 'message.member', 'hermes', 'NO_REPLY'))
  says('message.complete', '⚠️ The model returned only a silence marker for a message that needed a reply. Try again or rephrase.')
  expect(seen()).toEqual(['user', 'thinking'])
  await vi.waitFor(() => expect(seen()).toEqual(['user']))
  client.clear()
})

describe('a local member Hermes no longer lists', () => {
  it('keeps the name for older messages but leaves only current members and guests to talk to', () => {
    const r = room([ours, atlas, guest])
    const roster = { data: [nico], isSuccess: true, dataUpdatedAt: 1 }
    const group = toGroup(r, [nico], roster)
    expect(group.members.map((m) => m.name)).toEqual(['Nico', 'Alice'])
    expect(group.former?.map((m) => m.name)).toEqual(['Atlas'])
    for (const uncertain of [{ ...roster, dataUpdatedAt: 0 }, { ...roster, isSuccess: false }]) {
      expect(toGroup(r, [nico], uncertain).members).toHaveLength(3)
    }
  })

  it('credits older messages and keeps same-named groups apart after a departure', () => {
    const roster = { data: [nico], isSuccess: true, dataUpdatedAt: 1 }
    const message = {
      kind: 'message.member', actor: { kind: 'member', id: 'atlas' }, payload: { text: 'Hello' },
      created_at: 1, seq: 1, event_id: 'first',
    }
    const first = summarize(room([ours, atlas, guest], 'Trips'), [message], [nico], false, '', roster)
    const second = summarize(room([ours, guest], 'Trips', 'r2'), [], [nico], false, '', roster)
    expect(first.memberNames).toEqual(['Nico', 'Alice'])
    expect(first.lastLine).toBe('Atlas: Hello')
    expect(foldGroups([first, second])).toHaveLength(2)
  })

  it('addresses introductions and ordinary messages only to the members who are still here', async () => {
    const { useGroup, sendToGroup, prefetchGroup, useGroupLive } = await import('./groups')
    const client = new QueryClient()
    client.setQueryData(['agents'], [nico])
    const garden = room([ours, atlas], 'Garden', 'garden')
    client.setQueryData(['groups'], [garden])
    function Garden() {
      useGroup('garden')
      return null
    }
    renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Garden)))
    rpc.mockImplementation(async (method) => method === 'groups.state' ? { room: garden } : { events: [] })
    prefetchGroup('garden')
    await vi.waitFor(() => expect(useGroupLive.getState().rooms.garden?.loaded).toBe(true))
    await sendToGroup('garden', 'Introduce yourself in one line.')
    await sendToGroup('garden', 'Tea?')
    await sendToGroup('garden', '@Nico Coffee?')
    await sendToGroup('garden', '@everyone Lunch?')
    await sendToGroup('garden', '@Atlas Still there?')
    expect(asked('groups.send').map((p) => (p.payload as { text: string }).text)).toEqual([
      '@hermes Introduce yourself in one line.', '@hermes Tea?', '@hermes Coffee?', '@hermes Lunch?',
    ])
    client.clear()
  })

  it('keeps a refusal in plain words', async () => {
    const { friendlyError } = await import('./chats')
    expect(friendlyError('permission_denied')).toBe('This agent doesn’t have permission to do that.')
  })

  it('doesn’t try to seat a missing member in a new chat', async () => {
    const said = { ...room([ours, atlas], 'Trips'), latest_seq: 40 }
    rpc.mockImplementation(async (method) => method === 'groups.list' ? { rooms: [said] } :
      method === 'profiles.list' ? { profiles: [{ name: 'default', is_default: true, model: 'here' }] } : {})
    await expect(newGroupChat('r1')).rejects.toThrow('Atlas')
    expect(asked('groups.create')).toEqual([])
  })
})

it.each(['preparing', 'uploading', 'unchanged'])('keeps a group file and its words on the same server (%s)', async stage => {
  const { noteHome, setHermesIds } = await import('@/hermes/instance')
  const { forgetKeptFor } = await import('./kept')
  const { prefetchGroup, sendToGroup } = await import('./groups')
  setHermesIds(['env', 'vps'])
  noteHome(stage, 'vps')
  const file = new File(['Tea?'], 'note.txt', { type: 'text/plain' })
  vi.spyOn(file, 'arrayBuffer').mockImplementation(async () => {
    if (stage === 'preparing') forgetKeptFor('vps')
    return new TextEncoder().encode('Tea?').buffer
  })
  rpc.mockImplementation(async method => {
    if (method === 'groups.attachment.upload') {
      if (stage === 'uploading') forgetKeptFor('vps')
      return { attachment_id: 'note', name: file.name, size: file.size }
    }
    if (method === 'groups.state') return { room: room([], '', stage) }
    return { events: [] }
  })
  prefetchGroup(stage)
  await sendToGroup(stage, 'For this room', [file])
  const uploads = rpc.mock.calls.filter(([method]) => method === 'groups.attachment.upload')
  const messages = rpc.mock.calls.filter(([method]) => method === 'groups.send')
  expect(uploads).toHaveLength(stage === 'preparing' ? 0 : 1)
  expect(messages).toHaveLength(stage === 'unchanged' ? 1 : 0)
  if (stage === 'unchanged') {
    expect(messages[0][1]).toMatchObject({ payload: { text: expect.stringContaining('For this room'), attachments: [{ attachment_id: 'note' }] } })
    for (const call of [uploads[0], messages[0]]) expect(call.slice(3)).toEqual(['vps', expect.any(Function)])
  }
})

describe('a file sent to a group', () => {
  const umbrels = [{ name: 'umbrel-runtime', source: 'bundled' }]
  const texts = () => asked('groups.send').map((p) => (p.payload as { text: string }).text)

  /** A group on a Hermes of this version, with these plugins among its own. */
  async function group(id: string, version: string, plugins: object[] = []) {
    const { noteHome, setHermesIds, setHermesVersions } = await import('@/hermes/instance')
    const { prefetchGroup, useGroupLive } = await import('./groups')
    setHermesIds(['env', 'vps'])
    setHermesVersions([{ id: 'vps', hermesVersion: version }])
    noteHome(id, 'vps')
    get.mockImplementation(async (path) => (path === '/api/dashboard/plugins/hub' ? { plugins } : {}))
    rpc.mockImplementation(async (method, params) => {
      if (method === 'groups.attachment.upload') return { attachment_id: String(params?.name), name: params?.name, mime: params?.mime }
      return method === 'groups.state' ? { room: room([ours, atlas], 'Files', id) } : { events: [] }
    })
    prefetchGroup(id)
    await vi.waitFor(() => expect(useGroupLive.getState().rooms[id]?.loaded).toBe(true))
  }
  const file = (name: string) => new File(['a,b'], name, { type: 'text/csv' })

  it('is named in the message where Hermes doesn’t say what it’s called, and only there', async () => {
    const { sendToGroup } = await import('./groups')
    const send = (id: string) => sendToGroup(id, '@Nico Compare these', [file('2026.csv'), file('2025.csv')])
    await group('from-1.1', '1.1.1')
    await send('from-1.1')
    await group('before', '1.0.8')
    await send('before')
    await group('umbrel', '1.1.1', umbrels)
    await send('umbrel')
    expect(texts()).toEqual([
      '@hermes Compare these\n\nAttached, in this order: 2026.csv, 2025.csv', '@hermes Compare these', '@hermes Compare these',
    ])
  })

  it('goes again in the same words', async () => {
    const { retryGroup, sendToGroup } = await import('./groups')
    await group('again', '1.1.1')
    const answers = rpc.getMockImplementation()!
    let cut = true
    rpc.mockImplementation(async (method, ...rest) => {
      if (method !== 'groups.send' || !cut) return answers(method, ...rest)
      cut = false
      throw new Error('Lost the connection')
    })
    await sendToGroup('again', '', [file('list.csv')])
    get.mockImplementation(async () => ({ plugins: umbrels }))
    await retryGroup('again')
    expect(texts()).toEqual(['Attached: list.csv', 'Attached: list.csv'])
  })

  it.each([
    ['named', '1.1.1', [], '@hermes Compare these\n\nAttached: 2026.csv'],
    ['not named', '1.1.1', umbrels, '@hermes Compare these'],
  ])('goes once you’ve signed in again, %s as it would have been', async (how, version, plugins, words) => {
    const { sendToGroup, useGroupLive } = await import('./groups')
    const id = `signed-out-${how}`
    useGroupLive.setState({ rooms: {} })
    await group(id, version, plugins)
    const answers = rpc.getMockImplementation()!
    rpc.mockImplementation((method, ...rest) => (method === 'groups.attachment.upload' ? new Promise(() => {}) : answers(method, ...rest)))
    void sendToGroup(id, '@Nico Compare these', [file('2026.csv')])
    const carrier = carriers.get('group-messages')!
    // As the browser's database takes it, or refuses to. (It takes files too, which Node makes nameless.)
    const kept = (carrier.take() as { files: File[] }[]).map(({ files, ...message }) => ({ ...structuredClone(message), files }))
    useGroupLive.setState({ rooms: {} })
    await group(id, version, plugins)
    carrier.bring(kept)
    await vi.waitFor(() => expect(texts()).toEqual([words]))
  })
})

// You tap just as the phone wakes, on a connection that's gone. What you tapped goes again over the next.
describe('an OK in a group that goes down with the connection', () => {
  const wants = { command: 'rm -rf old', description: 'recursive delete' }
  const action = { member_id: 'hermes', task_id: 't1', execution_generation: 2, request_id: 'r1' }

  /** A group where Nico waits for your OK, with the connection gone until it's `back`. */
  async function waiting(id: string) {
    const { prefetchGroup, useGroup, useGroupLive } = await import('./groups')
    const client = new QueryClient()
    const plans = room([ours], 'Plans', id)
    client.setQueryData(['groups'], [plans])
    const Chat = () => void useGroup(id)
    renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Chat)))
    let back = () => {}
    const there = new Promise<void>((resolve) => (back = resolve))
    untilThere.mockImplementation((_hermes, send) => send().catch(() => there.then(send)))
    const cut = new Set(['groups.approve', 'groups.stop'])
    rpc.mockImplementation(async (method) => {
      if (cut.delete(method)) throw new Error('Lost connection to Hermes')
      if (method === 'groups.state') return { room: plans, driver_status: { working: true, pending_actions: [{ kind: 'approval', ...action, approval: wants }] } }
      if (method === 'session.list') return { sessions: [{ id: 'copy', title: `Group: ${id}` }] }
      return method === 'session.resume' ? { session_id: `${id}-rt` } : { events: [] }
    })
    prefetchGroup(id)
    await vi.waitFor(() => expect(asked('session.resume')).toHaveLength(1))
    await vi.waitFor(() => expect(useGroupLive.getState().rooms[id]?.approvals).toMatchObject([{ requestId: 'r1', status: 'pending' }]))
    client.clear()
    return () => back()
  }
  /** Nico's copy of the room asking, or asking again as it's heard anew: what it's told. */
  function ask(id: string) {
    const respond = vi.fn(() => true)
    requests.forEach((fn) => fn({ id: 'srq', method: 'approval', params: { session_id: `${id}-rt`, request_id: 'r1', ...wants }, respond, fail: vi.fn() } as unknown as ServerRequest))
    return respond.mock.calls
  }

  it('goes again', async () => {
    const { approveInGroup } = await import('./groups')
    const back = await waiting('yes')
    const yes = approveInGroup('yes', 'r1', 'once')
    back()
    await yes
    const said = { room_id: 'yes', ...action, choice: 'once' }
    expect(asked('groups.approve')).toEqual([said, said])
    expect(ask('yes')).toEqual([[{ choice: 'once' }]])
  })

  it('says which routines you kept, to the agent’s own copy of the room', async () => {
    const { approveInGroup } = await import('./groups')
    await waiting('several')
    const first = ask('several')
    await approveInGroup('several', 'r1', 'once', [1])
    expect([...first, ...ask('several')]).toEqual([[{ choice: 'once', include: [2] }], [{ choice: 'once', include: [2] }]])
  })

  it('isn’t meant any more once you’ve pressed Stop, which goes again too', async () => {
    const { approveInGroup, stopGroup } = await import('./groups')
    const back = await waiting('stopped')
    const first = ask('stopped')
    const taps = [approveInGroup('stopped', 'r1', 'once'), stopGroup('stopped')]
    back()
    await Promise.all(taps)
    expect(asked('groups.approve')).toHaveLength(1)
    expect(asked('groups.stop')).toHaveLength(2)
    expect([...first, ...ask('stopped')]).toEqual([])
  })
})
