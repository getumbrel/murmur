import { questionTag } from '@shared/live.ts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/hermes/gateway', () => ({ gateway: { onEvent: vi.fn(), onState: vi.fn() }, rpc: vi.fn() }))
vi.mock('@/hermes/compat', () => ({ listProfiles: vi.fn(), listEveryProfile: vi.fn() }))
// The chats, as a store of their own: only what's read here.
vi.mock('@/state/chats', async () => {
  const { create } = await import('zustand')
  return { useChats: create(() => ({ chats: {} as Record<string, unknown> })), clearUnread: vi.fn(async () => {}) }
})
// Two Hermes: an agent's id says which it's on ("k3f9~ada" is on k3f9).
vi.mock('@/hermes/instance', async (original) => ({
  ...(await original<typeof import('@/hermes/instance')>()),
  cardOwner: (id: string) => ({ hermes: id.includes('~') ? id.split('~')[0] : null, profile: id.split('~').at(-1)! }),
  hermesOf: (id: string) => (id.includes('~') ? id.split('~')[0] : null),
}))

const { waitKey } = await import('./ask-again')
const { useNotifications } = await import('@/features/notifications/notifications')
const { workingNow, watchWorking } = await import('./native-working')
const { localActivities, useStatus } = await import('./status')
const { useChats } = (await import('@/state/chats')) as unknown as { useChats: import('zustand').StoreApi<{ chats: Record<string, unknown> }> }

const scout = { id: 'scout', name: 'Scout', hue: 250, lastChat: { id: 'c9', title: 'Heat pump for an older house' } }
const ada = { id: 'k3f9~ada', name: 'Ada', hue: 192 }
const agents = [scout, ada]
const user = (at: number) => ({ kind: 'user', id: `u${at}`, text: 'Is a heat pump worth it?', at })
const chat = (id: string, profile: string, status: string, extra: Record<string, unknown> = {}) => ({
  id,
  profile,
  status,
  items: [],
  ready: true,
  title: 'Heat pump for an older house',
  ...extra,
})

describe('the agents at work, for the island', () => {
  beforeEach(() => {
    useChats.setState({ chats: {} })
    useStatus.setState({ remote: {}, owners: {}, finished: {} })
  })

  it('says each chat with one of your agents working or asking first, from what the lists read', () => {
    const seen = new Map()
    const chats = {
      c1: chat('c1', 'scout', 'working', { items: [user(1_000)] }),
      c2: chat('c2', 'k3f9~ada', 'waiting', { title: undefined, items: [user(3_000)] }),
      // Thinking is working; at rest, or broken, is nothing to show.
      c3: chat('c3', 'scout', 'thinking', { items: [user(2_000)] }),
      c4: chat('c4', 'scout', 'idle', { runtimeId: 'r4' }),
      c5: chat('c5', 'scout', 'error', { runtimeId: 'r5' }),
      // A turn Hermes began elsewhere, which this page hasn't shown yet.
      c6: chat('c6', 'scout', 'idle', { starting: true, items: [user(4_000)] }),
      // An agent this page doesn't know (gone, or not loaded yet): nothing to draw it with.
      c7: chat('c7', 'nobody', 'working'),
    }
    // Hermes's list also has c9 mid-turn, a chat this page doesn't have open (opened afresh, say): known by its agent's
    // latest chat. And x1, which is nobody's this page knows.
    const activity = { ...localActivities(chats as never), c9: 'working' as const, x1: 'waiting' as const }
    const said = workingNow(chats as never, activity, agents, seen, 5_000)
    expect(said.find((w) => w.tag === 'murmur:chat:c9')).toEqual({
      tag: 'murmur:chat:c9',
      agent: { id: 'scout', name: 'Scout', hue: 250, seed: 'scout' },
      title: 'Heat pump for an older house',
      href: '/chat/scout/c9',
      since: 5_000,
      state: 'working',
    })
    expect(said.filter((w) => w.tag !== 'murmur:chat:c9')).toEqual([
      {
        tag: 'murmur:chat:c1',
        agent: { id: 'scout', name: 'Scout', hue: 250, seed: 'scout' },
        title: 'Heat pump for an older house',
        href: '/chat/scout/c1',
        since: 1_000,
        state: 'working',
      },
      { tag: 'murmur:chat:c3', agent: { id: 'scout', name: 'Scout', hue: 250, seed: 'scout' }, title: 'Heat pump for an older house', href: '/chat/scout/c3', since: 2_000, state: 'working' },
      // On another Hermes: which one, as presence says it; its untitled chat is a new chat.
      { tag: 'murmur:chat:c2', hermes: 'k3f9', agent: { id: 'k3f9~ada', name: 'Ada', hue: 192, seed: 'k3f9~ada' }, title: 'New chat', href: '/chat/k3f9~ada/c2', since: 3_000, state: 'asking' },
      { tag: 'murmur:chat:c6', agent: { id: 'scout', name: 'Scout', hue: 250, seed: 'scout' }, title: 'Heat pump for an older house', href: '/chat/scout/c6', since: 4_000, state: 'working' },
    ])
  })

  it('keeps the waiting conversation on its own server when the same one is open here', () => {
    const chats = { c9: chat('c9', 'scout', 'idle', { runtimeId: 'here' }) }
    const other = { ...ada, lastChat: { id: 'c9', title: 'Kitchen garden' } }
    const activity = { ...localActivities(chats as never), 'chat/k3f9~ada/c9': 'waiting' as const }
    expect(workingNow(chats as never, activity, [scout, other], new Map())).toMatchObject([
      { hermes: 'k3f9', title: 'Kitchen garden', href: '/chat/k3f9~ada/c9', state: 'asking' },
    ])
  })

  it('never chooses a question locally and recognizes a confirmed future wait', () => {
    const ask = { key: 'k', words: 'Update the list?', answers: ['once', 'deny'] }
    const items = [{ key: 'read', words: 'Open' }, ask, { ...ask, key: 'later' }]
      .map((ask) => ({ kind: 'approval', status: 'pending', ask }))
    const chats = { c: chat('c', 'scout', 'waiting', { items }) }
    const now = (at: number, pending = false) => workingNow(chats as never, {}, agents, new Map(), 5000, { [waitKey('scout', 'c')]: { at, pending, wait: { id: 'w' } } })
    expect(workingNow(chats as never, { c: 'waiting' }, agents, new Map())[0].ask).toBeUndefined()
    expect(workingNow(chats as never, { c: 'working' }, agents, new Map())[0].ask).toBeUndefined()
    expect(now(6000)[0]).toMatchObject({ state: 'waiting', until: 6000, wait: { id: 'w' } })
    expect(now(6000, true)).toEqual([])
    expect(now(4000)).toEqual([])
  })

  it('counts a turn from when it began, through asking and answering, and a new turn afresh', () => {
    const seen = new Map()
    const now = (chats: Record<string, unknown>, at: number, s = seen) => workingNow(chats as never, localActivities(chats as never), agents, s, at)
    // Seen at rest first: the turn starts when it's seen to, not at some old message.
    expect(now({ c1: chat('c1', 'scout', 'idle', { runtimeId: 'r', items: [user(100)] }) }, 1_000)).toEqual([])
    const going = { c1: chat('c1', 'scout', 'working', { runtimeId: 'r', items: [user(100), user(2_000)] }) }
    expect(now(going, 2_050).map((w) => w.since)).toEqual([2_050])
    const asking = { c1: { ...going.c1, status: 'waiting' } }
    expect(now(asking, 9_000).map((w) => [w.state, w.since])).toEqual([['asking', 2_050]])
    expect(now(going, 12_000).map((w) => [w.state, w.since])).toEqual([['working', 2_050]])
    expect(now({ c1: { ...going.c1, status: 'idle' } }, 20_000)).toEqual([])
    expect(now(going, 30_000).map((w) => w.since)).toEqual([30_000])
    // Already going when the page first saw it: from its message, unless that's from long before.
    const fresh = new Map()
    expect(now({ c2: chat('c2', 'scout', 'working', { items: [user(40_000)] }) }, 45_000, fresh)[0].since).toBe(40_000)
    expect(now({ c3: chat('c3', 'scout', 'working', { items: [user(1)] }) }, 45 * 60_000, fresh)[0].since).toBe(45 * 60_000)
  })

  it('counts a turn once Hermes has its message, and one already going right through the next', () => {
    const seen = new Map()
    const now = (status: string, items: unknown[], at: number) => {
      const chats = { c1: chat('c1', 'scout', status, { runtimeId: 'r', items }) }
      return workingNow(chats as never, localActivities(chats as never), agents, seen, at).map((w) => w.since)
    }
    expect(now('thinking', [{ ...user(1_000), pending: true }], 1_000)).toEqual([])
    expect(now('thinking', [user(1_000)], 1_060)).toEqual([1_060])
    // A photo sent meanwhile is on its way for a while. The turn before it goes on.
    expect(now('working', [user(1_000), { ...user(5_000), pending: true }], 5_000)).toEqual([1_060])
  })

  it('does not record unseen chats in seen before their agent is known', () => {
    const seen = new Map()
    const chats = { c1: chat('c1', 'scout', 'working', { items: [user(1_000)] }) }
    // Agents not loaded yet: c1 is skipped and NOT recorded in seen.
    expect(workingNow(chats as never, localActivities(chats as never), [], seen, 5_000)).toEqual([])
    expect(seen.has(waitKey('scout', 'c1'))).toBe(false)
    // Once agents load, c1 still picks up its real user message timestamp instead of `now`.
    expect(workingNow(chats as never, localActivities(chats as never), agents, seen, 8_000)[0].since).toBe(1_000)
  })

  it('tells the app only when what the island shows changes, reads remote straight from status on launch, and refreshes on return', async () => {
    const working = vi.fn()
    const page = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState })
    let now = 1_000
    let heard!: () => void
    let finishRefresh: (() => void) | undefined
    const refresh = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishRefresh = resolve
        }),
    )
    const watch = watchWorking({ working }, page as never, new Promise<void>((done) => (heard = done)), () => now, refresh)
    // Nothing until it knows the agents, and the page has heard from Hermes what's mid-turn (an empty list before then
    // would end every activity the app has).
    useChats.setState({ chats: { c1: chat('c1', 'scout', 'idle', { runtimeId: 'r' }) } })
    // Simulate refreshActivity() populating useStatus.remote right before `ready` resolves — never racing React commit.
    useStatus.setState({ remote: { c9: { status: 'working', title: 'Heat pump for an older house' } } })
    watch.with(agents)
    expect(working).not.toHaveBeenCalled()
    heard()
    await Promise.resolve()
    await Promise.resolve()
    expect(working).toHaveBeenCalledTimes(1)
    expect(working).toHaveBeenLastCalledWith([expect.objectContaining({ tag: 'murmur:chat:c9', state: 'working', since: 1_000 })])

    // Clear remote back to idle.
    useStatus.setState({ remote: {} })
    expect(working).toHaveBeenLastCalledWith([])

    now = 2_000
    useChats.setState({ chats: { c1: chat('c1', 'scout', 'working', { runtimeId: 'r', items: [user(2_000)] }) } })
    expect(working).toHaveBeenCalledTimes(3)
    // A reply streaming in, word by word: nothing the island shows.
    for (let i = 0; i < 40; i++) {
      now += 100
      useChats.setState({ chats: { c1: chat('c1', 'scout', 'working', { runtimeId: 'r', items: [user(2_000), { kind: 'assistant', id: 'a', text: 'x'.repeat(i), streaming: true, at: 2_100 }] }) } })
    }
    expect(working).toHaveBeenCalledTimes(3)
    useChats.setState({ chats: { c1: chat('c1', 'scout', 'waiting', { runtimeId: 'r' }) } })
    useChats.setState({ chats: { c1: chat('c1', 'scout', 'waiting', { runtimeId: 'r', title: 'Heat pump for an older house' }) } })
    expect(working.mock.calls.slice(1).map(([now]) => now.map((w: { state: string; since: number }) => `${w.state} ${w.since}`))).toEqual([[], ['working 2000'], ['asking 2000']])

    // Back to the front: refreshes before emitting so stale pre-sleep state is never sent.
    page.visibilityState = 'hidden'
    page.dispatchEvent(new Event('visibilitychange'))
    expect(working).toHaveBeenCalledTimes(4)
    expect(refresh).not.toHaveBeenCalled()
    page.visibilityState = 'visible'
    page.dispatchEvent(new Event('visibilitychange'))
    expect(refresh).toHaveBeenCalledTimes(1)
    // Still waiting for refresh: stale state was not emitted yet.
    expect(working).toHaveBeenCalledTimes(4)
    finishRefresh!()
    await Promise.resolve()
    await Promise.resolve()
    expect(working).toHaveBeenCalledTimes(5)
    expect(working).toHaveBeenLastCalledWith([expect.objectContaining({ tag: 'murmur:chat:c1', state: 'asking', since: 2_000 })])

    useChats.setState({ chats: { c1: chat('c1', 'scout', 'idle', { runtimeId: 'r' }) } })
    expect(working).toHaveBeenLastCalledWith([])
    expect(working).toHaveBeenCalledTimes(6)
    // Hermes's list, polled via useStatus: a chat busy elsewhere, then a chat here at rest though the list still says busy (here wins).
    useStatus.setState({ remote: { c9: { status: 'working', title: 'Heat pump for an older house' }, c1: { status: 'working', title: 'Other' } } })
    expect(working).toHaveBeenLastCalledWith([expect.objectContaining({ tag: 'murmur:chat:c9', title: 'Heat pump for an older house', since: now })])
    expect(working).toHaveBeenCalledTimes(7)
    watch.stop()
    useChats.setState({ chats: { c1: chat('c1', 'scout', 'working', { runtimeId: 'r' }) } })
    useStatus.setState({ remote: {} })
    page.dispatchEvent(new Event('visibilitychange'))
    expect(working).toHaveBeenCalledTimes(7)
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('never emits if stopped before ready resolves', async () => {
    const working = vi.fn()
    const page = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState })
    let heard!: () => void
    const watch = watchWorking({ working }, page as never, new Promise<void>((done) => (heard = done)))
    watch.with(agents)
    watch.stop()
    heard()
    await Promise.resolve()
    await Promise.resolve()
    expect(working).not.toHaveBeenCalled()
  })

  it('says a turn that begins after the page was left, when its message was on its way by then', async () => {
    const working = vi.fn()
    const page = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState })
    const watch = watchWorking({ working }, page as never, Promise.resolve(), () => 1_000, async () => {})
    const photo = (status: string, extra = {}) =>
      useChats.setState({ chats: { c1: chat('c1', 'scout', status, { runtimeId: 'r', items: [{ ...user(1_000), ...extra }] }) } })
    watch.with(agents)
    await vi.waitFor(() => expect(working).toHaveBeenLastCalledWith([]))
    photo('thinking', { pending: true })
    page.visibilityState = 'hidden'
    page.dispatchEvent(new Event('visibilitychange'))
    expect(working).toHaveBeenCalledTimes(1)
    photo('thinking')
    expect(working).toHaveBeenLastCalledWith([expect.objectContaining({ tag: 'murmur:chat:c1', state: 'working' })])
    // From then on Murmur's server tells the app.
    photo('idle')
    expect(working).toHaveBeenCalledTimes(2)
    watch.stop()
  })
})

describe('an agent left out on this device', () => {
  const chats = {
    c1: chat('c1', 'scout', 'working', { items: [user(1_000)] }),
    c2: chat('c2', ada.id, 'waiting', { items: [user(2_000)] }),
  }

  it('shows no work or wait of its own, and what it was showing goes, once', () => {
    const seen = new Map()
    const held = { [waitKey(ada.id, 'c3')]: { at: 9_000, wait: { id: 'w' } } }
    const now = (muted = {}, known = seen) =>
      workingNow(chats as never, localActivities(chats as never), agents, known, 5_000, held, muted).map((w) => `${w.tag.split(':').at(-1)} ${w.state} ${w.since}`)
    expect(now()).toEqual(['c1 working 1000', 'c2 asking 2000', 'c3 waiting 5000'])
    expect(now({ [ada.id]: true })).toEqual(['c1 working 1000', 'c2 gone 2000', 'c3 gone 5000'])
    expect(now({ [ada.id]: true })).toEqual(['c1 working 1000'])
    // Heard again, it's there as it is.
    expect(now()).toEqual(['c1 working 1000', 'c2 asking 2000', 'c3 waiting 5000'])
    // Never shown, there's nothing to take back.
    expect(now({ [ada.id]: true }, new Map())).toEqual(['c1 working 1000'])
  })

  it('has its card withdrawn though it’s still at work, whatever else changes meanwhile', async () => {
    const working = vi.fn()
    const page = Object.assign(new EventTarget(), { visibilityState: 'visible' })
    const replies: ((live: unknown) => void)[] = []
    vi.stubGlobal('fetch', (_: string, { body }: { body: string }) =>
      new Promise<Response>((done) => replies.push((live) => done(Response.json({ ...JSON.parse(body), live })))))
    useStatus.setState({ remote: {} })
    useChats.setState({ chats })
    const watch = watchWorking({ working }, page as never, Promise.resolve(), () => 5_000, async () => {})
    const said = () => working.mock.lastCall![0].map((w: { agent: { id: string }; state: string; rev?: number }) => `${w.agent.id} ${w.state} ${w.rev ?? '-'}`)
    try {
      watch.with(agents)
      await vi.waitFor(() => expect(said()).toEqual(['scout working -', 'k3f9~ada asking -']))
      replies.shift()!({ state: 'asking', rev: 7, q: questionTag('k'), detail: { v: 1, ask: { key: 'k', words: 'Book it?' } } })
      await vi.waitFor(() => expect(said()).toEqual(['scout working -', 'k3f9~ada asking 7']))

      useNotifications.setState({ muted: { [ada.id]: true } })
      expect(said()).toEqual(['scout working -', 'k3f9~ada gone -'])
      // Scout finishes while the number is on its way.
      useChats.setState({ chats: { c2: chats.c2 } })
      expect(said()).toEqual([])
      replies.shift()!({ state: 'asking', rev: 8, q: questionTag('k'), detail: { v: 1, ask: { key: 'k', words: 'Book it?' } } })
      await vi.waitFor(() => expect(said()).toEqual(['k3f9~ada gone 8']))
      expect(working.mock.lastCall![0][0]).not.toHaveProperty('ask')
      useChats.setState({ chats })
      expect(said()).toEqual(['scout working -'])
    } finally {
      watch.stop()
      useNotifications.setState({ muted: {} })
      vi.unstubAllGlobals()
    }
  })
})

it('starts the clock afresh after waiting and withdraws a cancelled wait once', () => {
  const seen = new Map()
  const held = { [waitKey('scout', 'c9')]: { wait: { id: 'w' }, at: 3_601_000, row: 9 } }
  workingNow({}, {}, agents, seen, 1000, held)
  expect(workingNow({}, { c9: 'working' }, agents, seen, 3_601_000)[0].since).toBe(3_601_000)
  expect(workingNow({}, { c9: 'waiting' }, agents, seen, 3_602_000)[0].since).toBe(3_601_000)
  workingNow({}, {}, agents, seen, 3_603_000, { [waitKey('scout', 'c9')]: { wait: { id: 'w' }, at: 7_201_000 } })
  const gone = workingNow({}, {}, agents, seen, 3_604_000)
  expect(gone).toEqual([expect.objectContaining({ tag: 'murmur:chat:c9', state: 'gone' })])
  expect(gone[0]).not.toHaveProperty('until')
  expect(workingNow({}, {}, agents, seen, 3_605_000)).toEqual([])
})

it('rechecks a cached wait off screen before speaking again, even if other stores update', async () => {
  const { useAskAgain } = await import('./ask-again')
  useChats.setState({ chats: {} })
  useStatus.setState({ remote: {} })
  useAskAgain.setState({ held: {} })
  const working = vi.fn()
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  let reply!: (response: Response) => void
  vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => { reply = resolve }))
  const watch = watchWorking({ working }, page as never, Promise.resolve(), () => 1000, async () => {})
  try {
    watch.with(agents)
    await Promise.resolve()
    useAskAgain.setState({ held: { [waitKey('scout', 'c9')]: { wait: { id: 'w' }, at: 9000, row: 7 } } })
    expect(working).toHaveBeenLastCalledWith([expect.objectContaining({ state: 'waiting' })])
    page.visibilityState = 'hidden'
    page.dispatchEvent(new Event('visibilitychange'))
    working.mockClear()
    page.visibilityState = 'visible'
    page.dispatchEvent(new Event('visibilitychange'))
    useStatus.setState({ remote: {} })
    watch.with(agents)
    expect(working).not.toHaveBeenCalled()
    reply(Response.json({ held: [] }))
    await vi.waitFor(() => expect(working).toHaveBeenCalledTimes(1))
    expect(working).toHaveBeenCalledWith([expect.objectContaining({ state: 'gone' })])
  } finally {
    watch.stop()
    useAskAgain.setState({ held: {} })
    vi.unstubAllGlobals()
  }
})

it('leaves Try now off a dashboard wait and drops the restriction when it ends', () => {
  const seen = new Map()
  const held = { [waitKey('scout', 'c9')]: { at: 9000, wait: { id: 'w', now: false as const } } }
  expect(workingNow({}, {}, agents, seen, 1000, held)[0]).toMatchObject({ state: 'waiting', wait: { id: 'w', now: false } })
  expect(workingNow({}, {}, agents, seen, 2000)[0]).not.toHaveProperty('wait')
})

it('reports the numbered selection, drops a late read and matches a wait by id', async () => {
  const { useAskAgain } = await import('./ask-again')
  const working = vi.fn()
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  const tag = 'murmur:chat:c'
  const hermes = 'k3f9'
  const ask = { key: 'later', words: 'Selected', answers: ['once', 'deny'] }
  const waiting = (key: string) => chat('c', ada.id, 'waiting', { runtimeId: 'r', items:
    ['first', key].map((k) => ({ kind: 'approval', status: 'pending', ask: { ...ask, key: k } })) })
  const selected = { state: 'asking', rev: 12, q: questionTag(ask.key), detail: { v: 1, ask } }
  const response = (live: unknown) => Response.json({ tag, hermes, live })
  let finish!: (value: Response) => void
  const read = vi.fn()
    .mockResolvedValueOnce(response(selected))
    .mockReturnValueOnce(new Promise<Response>((resolve) => { finish = resolve }))
    .mockResolvedValueOnce(response({ state: 'working', rev: 14 }))
    .mockResolvedValueOnce(response({ state: 'waiting', rev: 15, detail: { v: 1, wait: { id: 'wrong' } } }))
    .mockResolvedValueOnce(response({ state: 'waiting', rev: 16, detail: { v: 1, wait: { id: 'next', now: false } } }))
  vi.stubGlobal('fetch', read)
  useStatus.setState({ remote: {} })
  useChats.setState({ chats: { c: waiting('later') } })
  useAskAgain.setState({ held: {} })
  const watch = watchWorking({ working }, page as never, Promise.resolve(), () => 1000)
  const last = () => working.mock.lastCall?.[0][0]
  try {
    watch.with([ada])
    await vi.waitFor(() => expect(last()).toMatchObject({ tag, hermes, state: 'asking', ask, q: selected.q, rev: 12 }))
    expect(working.mock.calls[0][0][0].ask).toBeUndefined()
    expect(read).toHaveBeenCalledWith('/murmur/notifications/live', expect.objectContaining({ body: JSON.stringify({ tag, hermes }) }))
    useChats.setState({ chats: { c: waiting('new') } })
    expect(last().ask).toBeUndefined()
    useChats.setState({ chats: { c: chat('c', ada.id, 'working', { runtimeId: 'r' }) } })
    finish(response({ ...selected, rev: 13 }))
    await vi.waitFor(() => expect(last()).toMatchObject({ state: 'working', rev: 14 }))
    expect(working.mock.calls.some(([rows]) => rows[0]?.rev === 13)).toBe(false)
    useChats.setState({ chats: {} })
    const hold = (id: string) => useAskAgain.setState({ held: { [waitKey(ada.id, 'c')]: { wait: { id }, at: 9000, row: 7 } } })
    hold('old')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(last()?.wait).toBeUndefined()
    hold('next')
    await vi.waitFor(() => expect(last()).toMatchObject({ tag, hermes, state: 'waiting', rev: 16, wait: { id: 'next', now: false } }))
  } finally {
    watch.stop()
    useAskAgain.setState({ held: {} })
    vi.unstubAllGlobals()
  }
})

it('refreshes the numbered question when only the earlier clarification changes', async () => {
  const working = vi.fn()
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  const set = (key: string) => {
    useChats.setState({ chats: { c: chat('c', ada.id, 'waiting', { runtimeId: 'r', items: [
      { kind: 'clarify', status: 'pending', question: { key, words: 'Which colour?' } },
      { kind: 'approval', status: 'pending', ask: { key: 'later', words: 'echo one' } },
    ] }) } })
  }
  const read = vi.fn()
  for (const key of ['first', 'second']) read.mockResolvedValueOnce(Response.json({
    tag: 'murmur:chat:c', hermes: 'k3f9', live: { state: 'asking', rev: key === 'first' ? 10 : 11,
      q: questionTag(key), detail: { v: 1, ask: { key, words: 'Which colour?' } } },
  }))
  vi.stubGlobal('fetch', read)
  useStatus.setState({ remote: {} })
  set('first')
  const watch = watchWorking({ working }, page as never, Promise.resolve(), () => 1000)
  try {
    watch.with([ada])
    await vi.waitFor(() => expect(working.mock.lastCall?.[0][0]?.ask?.key).toBe('first'))
    set('second')
    await vi.waitFor(() => expect(working.mock.lastCall?.[0][0]?.ask?.key).toBe('second'))
  } finally {
    watch.stop()
    vi.unstubAllGlobals()
  }
})
