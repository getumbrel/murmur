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
  hermesOf: (id: string) => (id.includes('~') ? id.split('~')[0] : null),
}))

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

  it('does not record unseen chats in seen before their agent is known', () => {
    const seen = new Map()
    const chats = { c1: chat('c1', 'scout', 'working', { items: [user(1_000)] }) }
    // Agents not loaded yet: c1 is skipped and NOT recorded in seen.
    expect(workingNow(chats as never, localActivities(chats as never), [], seen, 5_000)).toEqual([])
    expect(seen.has('c1')).toBe(false)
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
})
