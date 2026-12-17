import { createHash } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startServer, type RunningServer } from './app.ts'
import { createHermes } from './hermes.ts'
import { createSaid, FIRST_MS, LISTED, LOOK_MS, RECENT, SETTLE_MS, stopSaid, TAIL, WHOLE_MS, type SaidHermes } from './said.ts'
import { SAID_LENGTH, SAID_MOST, SAID_READING, type SaidRow } from '../shared/said.ts'

// A Hermes as said.ts meets it: an agent's chats listed newest first (the
// archived ones on their own) and tagged as they stand, each chat's newest
// messages a page at a time, who its agents are, and the socket's
// session.list for the main chat Hermes hides.

type ChatRow = {
  id: string
  title?: string
  last_active?: number
  message_count?: number
  archived?: boolean
  pinned?: boolean
  source?: string
  transcript_revision?: number
  rewind_count?: number
}

let nextId = 1
const you = (content: string, timestamp = 1): SaidRow => ({ id: nextId++, role: 'user', content, timestamp })
const agent = (content: string, timestamp = 2): SaidRow => ({ id: nextId++, role: 'assistant', content, timestamp })
const step = (): SaidRow[] => [
  { id: nextId++, role: 'assistant', content: '', tool_calls: [{ id: 'c', function: { name: 'terminal' } }], timestamp: 3 },
  { id: nextId++, role: 'tool', content: '{"output":"ok"}', timestamp: 3 },
]

function fakeHermes() {
  const state = {
    /** Newest first, as Hermes lists them. */
    chats: [] as ChatRow[],
    rows: {} as Record<string, SaidRow[]>,
    /** The agent's main chat, hidden from the list. */
    bot: undefined as (ChatRow & { resolved_id?: string }) | undefined,
    /** What Hermes doesn't answer for: 'list', 'archive', 'main', or a chat's id. */
    silent: new Set<string>(),
    /** What it answers for with a 200 that isn't what was asked for (its sign-in page's JSON, say): the same names. */
    garbled: new Set<string>(),
    /** Every transcript page asked for, as `chat:limit@offset`. */
    read: [] as string[],
    listed: 0,
    /** Every list asked for: how many chats of it, and `archive` for the archived ones. */
    lists: [] as string[],
    /** The most requests Hermes was answering at once. */
    busiest: 0,
    answering: 0,
    slow: 0,
    /** How long each answer takes, on the clock Murmur's server goes by. */
    takes: 0,
    /** Whether it tags its lists, and says so when one hasn't changed (Hermes 1.0). */
    tags: true,
    /** Lists it didn't send again, the one asked for being the one it sent before. */
    same: 0,
    peeks: 0,
    /** Its agents, once it's one that says who they are. A list asked of any other is a 404. */
    agents: undefined as string[] | undefined,
    /** How often it was asked who they are. */
    asked: 0,
    /** How a page of messages says it's ordered (Hermes 1.0 says; an older one doesn't). */
    order: undefined as string | undefined,
    /** An older Hermes: its latest pages come newest first. */
    backwards: false,
    /** Called as each page of messages is about to be answered. */
    onRead: undefined as ((chat: string) => void) | undefined,
  }
  const read = async (path: string) => {
      const url = new URL(path, 'http://hermes')
      // Who its agents are is a small thing beside its chats: answered at once, and counted on its own.
      if (url.pathname === '/api/profiles') {
        state.asked++
        return state.agents ? { profiles: state.agents.map((name) => ({ name })) } : null
      }
      state.busiest = Math.max(state.busiest, ++state.answering)
      if (state.slow) await new Promise((done) => setTimeout(done, state.slow))
      state.answering--
      clock += state.takes
      const offset = Number(url.searchParams.get('offset') ?? 0)
      const limit = Number(url.searchParams.get('limit'))
      if (url.pathname === '/api/sessions') {
        const archive = url.searchParams.get('archived') === 'only'
        state.lists.push(archive ? 'archive' : String(limit))
        if (state.silent.has(archive ? 'archive' : 'list')) return null
        if (state.garbled.has(archive ? 'archive' : 'list')) return { sessions: 'nope', messages: { a: 1 } }
        expect(url.searchParams.get('exclude_sources')).toContain('cron')
        if (!archive) state.listed++
        const page = state.chats.filter((c) => !!c.archived === archive && c.source !== 'cron').slice(offset, offset + limit)
        // Hermes adds any pinned chat a page missed, archived or not.
        return { sessions: [...page, ...state.chats.filter((c) => c.pinned && c.source !== 'cron' && !page.includes(c))] }
      }
      const chat = /^\/api\/sessions\/([^/]+)\/messages$/.exec(url.pathname)?.[1]
      if (!chat) return null
      const id = decodeURIComponent(chat)
      state.read.push(`${id}:${limit}@${offset}`)
      if (state.silent.has(id)) return null
      if (state.garbled.has(id)) return { sessions: 'nope', messages: { a: 1 } }
      expect(url.searchParams.get('order')).toBe('latest')
      state.onRead?.(id)
      const rows = state.rows[id] ?? []
      const end = Math.max(0, rows.length - offset)
      const messages = rows.slice(Math.max(0, end - limit), end)
      return { messages: state.backwards ? messages.reverse() : messages, ...(state.order && { pagination: { order: state.order } }) }
  }
  const hermes = {
    read,
    readTagged: async (path: string, have?: string) => {
      const profile = new URL(path, 'http://hermes').searchParams.get('profile') ?? ''
      if (state.agents && !state.agents.includes(profile)) return { gone: true }
      const body = await read(path)
      if (!body) return null
      const tag = state.tags ? `"${createHash('sha256').update(JSON.stringify(body)).digest('hex')}"` : undefined
      if (tag && have === tag) {
        state.same++
        return { same: true }
      }
      return { body, tag }
    },
    peek: async () => {
      state.peeks++
      return state.silent.has('main') ? [null] : state.garbled.has('main') ? [{ sessions: 'nope' }] : [{ sessions: state.bot ? [state.bot] : [] }]
    },
  } as unknown as SaidHermes
  return { state, hermes }
}

let dir: string
let clock: number
let made: ReturnType<typeof createSaid>[]
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'said-'))
  clock = 1_000_000
  nextId = 1
  made = []
})
afterEach(() => {
  // No look left waiting for its turn outlives its test.
  for (const said of made) said.stop()
  rmSync(dir, { recursive: true, force: true })
})

const create = (deps: Parameters<typeof createSaid>[0]) => {
  const said = createSaid(deps)
  made.push(said)
  return said
}

function setup() {
  const { state, hermes } = fakeHermes()
  const file = (id: string) => join(dir, 'said', `${id}.json`)
  const said = create({ hermes: (id) => (id === 'gone' ? null : hermes), file, now: () => clock })
  /** Asked again once a look's due (or `after` longer than that), and that look done. */
  const again = async (connection = 'h1', after = LOOK_MS) => {
    clock += after
    await said.answer(connection, 'default')
    await said.refresh(connection, 'default')
    return said.list(connection, 'default')
  }
  return { state, said, again, file }
}

describe('the last thing said in each chat', () => {
  it('is each chat’s newest reply, or the person’s message when that’s newer', async () => {
    const { state, said } = setup()
    state.chats = [
      { id: 'c2', last_active: 20, message_count: 3 },
      { id: 'c1', last_active: 10, message_count: 2 },
    ]
    state.rows.c1 = [you('What size furnace filter?', 9), agent('It takes a **16×25×1** filter.', 10)]
    state.rows.c2 = [you('Hi', 18), agent('Hello!', 19), you('Any flights to Lisbon?', 20)]
    const answer = await said.answer('h1', 'default')
    expect(answer.reading).toBe(false)
    expect(answer.said).toEqual({
      c2: { text: 'Any flights to Lisbon?', at: 20_000, by: 'you', v: expect.any(String) },
      c1: { text: 'It takes a 16×25×1 filter.', at: 10_000, by: 'agent', v: expect.any(String) },
    })
  })

  it('reads older lines once per revision without replacing the newest window', async () => {
    const { state, said } = setup()
    state.chats = Array.from({ length: LISTED + 2 }, (_, i) => ({ id: 'c' + i, last_active: 200 - i, message_count: 2 }))
    state.rows.c0 = [you('Hi'), agent('First')]
    state.rows.c100 = [you('Hi'), agent('Older')]
    await said.answer('h1', 'default')
    state.read.length = 0
    const older = () => said.older('h1', 'default', LISTED)
    const [one, two] = await Promise.all([older(), older()])
    expect(one?.said.c100.text).toBe('Older')
    expect(two).toEqual(one)
    expect(said.list('h1','default').said.c0.text).toBe('First')
    await older()
    expect(state.read.filter(r => r.startsWith('c100:'))).toHaveLength(1)
    state.chats[100].transcript_revision = 1
    state.rows.c100 = [you('Hi'), agent('Revised')]
    expect((await older())?.said.c100.text).toBe('Revised')
  })

  it('costs one small request a chat, newest chats first', async () => {
    const { state, said } = setup()
    state.chats = Array.from({ length: 5 }, (_, i) => ({ id: `c${5 - i}`, last_active: 50 - i, message_count: 2 }))
    for (const c of state.chats) state.rows[c.id] = [you('q'), agent(`a ${c.id}`)]
    await said.answer('h1', 'default')
    expect(state.read).toEqual(['c5', 'c4', 'c3', 'c2', 'c1'].map((id) => `${id}:${TAIL[0]}@0`))
  })

  it('reads a chat again only once it’s changed, and no more often than every few seconds', async () => {
    const { state, said, again } = setup()
    state.chats = [
      { id: 'c2', last_active: 20, message_count: 2 },
      { id: 'c1', last_active: 10, message_count: 2 },
    ]
    state.rows.c1 = [you('a'), agent('first')]
    state.rows.c2 = [you('b'), agent('second')]
    await said.answer('h1', 'default')
    expect(state.read).toHaveLength(2)

    // Asked again a second later: nothing is looked for yet, and it says a look is on its way.
    state.chats[0] = { id: 'c2', last_active: 30, message_count: 4 }
    state.rows.c2.push(you('c', 29), agent('third', 30))
    clock += 1000
    const listings = state.listed
    const soon = await said.answer('h1', 'default')
    expect(soon.said.c2.text).toBe('second')
    expect(soon.reading).toBe(true)
    expect(state.listed).toBe(listings)

    // A few seconds on, only the chat that moved is read.
    state.read.length = 0
    expect((await again()).said.c2).toMatchObject({ text: 'third', at: 30_000, by: 'agent' })
    expect(state.read).toEqual([`c2:${TAIL[0]}@0`])

    // Nothing moved: Hermes is asked for its list, and no chat.
    state.read.length = 0
    await again()
    expect(state.read).toEqual([])
  })

  it('looks once more when it was asked too soon after a look, so a reply that just landed is found', async () => {
    vi.useFakeTimers()
    try {
      const { state, said } = setup()
      state.chats = [{ id: 'c1', last_active: 10, message_count: 1 }]
      state.rows.c1 = [you('What’s the weather?', 10)]
      expect((await said.answer('h1', 'default')).said.c1.by).toBe('you')

      // The reply lands a second later, and the app asks: too soon for a look, so one is set for when it's due.
      state.rows.c1.push(agent('Sunny, 21°.', 11))
      state.chats = [{ id: 'c1', last_active: 11, message_count: 2 }]
      clock += 1000
      const listings = state.listed
      for (let asked = 0; asked < 3; asked++) expect(await said.answer('h1', 'default')).toMatchObject({ said: { c1: { by: 'you' } }, reading: true })
      expect(state.listed).toBe(listings)
      clock += LOOK_MS - 1000
      await vi.advanceTimersByTimeAsync(LOOK_MS - 1000)
      // One look for the three asks. The app, told it was reading, asks again and has its line; nothing more is set off.
      expect(state.listed).toBe(listings + 1)
      expect(await said.answer('h1', 'default', true)).toMatchObject({ said: { c1: { text: 'Sunny, 21°.', by: 'agent' } }, reading: false })
      await vi.advanceTimersByTimeAsync(LOOK_MS * 3)
      expect(state.listed).toBe(listings + 1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('looks again after a look that was going on when it was asked', async () => {
    vi.useFakeTimers()
    try {
      const { state, said } = setup()
      state.slow = 300
      // Four chats: the newest three are read side by side, then the fourth.
      state.chats = [{ id: 'c1', last_active: 10, message_count: 1 }, ...['x1', 'x2', 'x3'].map((id) => ({ id, last_active: 5, message_count: 1 }))]
      for (const c of state.chats) state.rows[c.id] = [you('What’s the weather?', 10)]
      const first = said.answer('h1', 'default')
      // The look has read the chat already when its reply lands and the app asks about it.
      await vi.advanceTimersByTimeAsync(650)
      clock += 650
      state.rows.c1.push(agent('Sunny, 21°.', 11))
      state.chats[0] = { id: 'c1', last_active: 11, message_count: 2 }
      const asked = said.answer('h1', 'default')
      await vi.advanceTimersByTimeAsync(600)
      expect((await first).said.c1.by).toBe('you')
      expect(await asked).toMatchObject({ said: { c1: { by: 'you' } }, reading: true })
      // Asking again for the answer alone starts nothing; the look that follows finds the reply.
      expect((await said.answer('h1', 'default', true)).reading).toBe(true)
      clock += LOOK_MS
      await vi.advanceTimersByTimeAsync(LOOK_MS + 600)
      expect(await said.answer('h1', 'default', true)).toMatchObject({ said: { c1: { text: 'Sunny, 21°.' } }, reading: false })
      // (The first look listed every chat; the one that followed, the dozen.)
      expect(state.lists.slice(0, 2).sort()).toEqual([String(LISTED), 'archive'].sort())
      expect(state.lists.slice(2)).toEqual([String(RECENT)])
    } finally {
      vi.useRealTimers()
    }
  })

  it('takes asks made in the same breath as one look’s worth: the app often asks twice at once', async () => {
    vi.useFakeTimers()
    try {
      const { state, said } = setup()
      state.chats = [{ id: 'c1', last_active: 10, message_count: 1 }]
      state.rows.c1 = [you('What’s the weather?', 10)]
      await said.answer('h1', 'default')
      state.rows.c1.push(agent('Sunny, 21°.', 11))
      state.chats = [{ id: 'c1', last_active: 11, message_count: 2 }]
      clock += LOOK_MS
      const listings = state.listed

      // Two asks a few milliseconds apart, the second while the first one's look goes on, a third just after it.
      state.slow = 50
      const asks = [said.answer('h1', 'default')]
      clock += 4
      asks.push(said.answer('h1', 'default'))
      await vi.advanceTimersByTimeAsync(150)
      clock += 150
      asks.push(said.answer('h1', 'default'))
      for (const answer of await Promise.all(asks)) expect(answer).toMatchObject({ said: { c1: { text: 'Sunny, 21°.' } }, reading: false })
      // No look is left to follow, and the app has nothing to ask again for.
      await vi.advanceTimersByTimeAsync(LOOK_MS * 3)
      expect(state.listed).toBe(listings + 1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('checks older and archived chats on the first ask a minute after a slow listing began', async () => {
    const { state, said } = setup()
    state.chats = Array.from({ length: RECENT + 2 }, (_, i) => ({
      id: 'c' + i, message_count: 4, last_active: 50 - i, rewind_count: 0, archived: i > RECENT,
    }))
    for (const c of state.chats) state.rows[c.id] = [you('Hi'), agent('Earlier'), you('Again'), agent('Last')]
    const start = clock
    state.takes = 500
    await said.answer('h1', 'default')
    state.takes = 0
    for (const c of state.chats.slice(RECENT)) {
      state.rows[c.id].splice(-2)
      c.rewind_count = 1
    }
    clock += LOOK_MS
    expect((await said.answer('h1', 'default')).said.c12.text).toBe('Last')
    clock = start + WHOLE_MS + 400
    const { said: next } = await said.answer('h1', 'default')
    expect([next.c12.text, next.c13.text]).toEqual(['Earlier', 'Earlier'])
  })

  it('starts a look for someone only collecting an answer, when none has been made for a while', async () => {
    const { state, said } = setup()
    state.chats = [{ id: 'c1', last_active: 10, message_count: 2 }]
    state.rows.c1 = [you('a'), agent('first')]
    await said.answer('h1', 'default')
    state.rows.c1.push(you('b'), agent('second'))
    state.chats = [{ id: 'c1', last_active: 11, message_count: 4 }]
    clock += LOOK_MS
    expect(await said.answer('h1', 'default', true)).toMatchObject({ said: { c1: { text: 'second' } }, reading: false })
  })

  it('reads a chat that only gained messages, with its last activity as it was', async () => {
    const { state, said, again } = setup()
    state.chats = [{ id: 'c1', last_active: 10, message_count: 2 }]
    state.rows.c1 = [you('a'), agent('first')]
    await said.answer('h1', 'default')
    state.chats = [{ id: 'c1', last_active: 10, message_count: 4 }]
    state.rows.c1.push(you('b'), agent('second'))
    expect((await again()).said.c1.text).toBe('second')
  })

  it('looks back past a run of steps, as far as what it read before', async () => {
    const { state, said, again } = setup()
    state.chats = [{ id: 'c1', last_active: 10, message_count: 2 }]
    state.rows.c1 = [you('Tidy my downloads', 9), agent('On it, this will take a while.', 10)]
    await said.answer('h1', 'default')

    // Mid-turn: steps and nothing said. One page reaches the message the last look began from.
    state.rows.c1.push(...step(), ...step())
    state.chats = [{ id: 'c1', last_active: 11, message_count: 6 }]
    state.read.length = 0
    expect((await again()).said.c1.text).toBe('On it, this will take a while.')
    expect(state.read).toEqual([`c1:${TAIL[0]}@0`])

    // More of them since than a first page holds: a second reaches the last look's, and stops there.
    for (let i = 0; i < 4; i++) state.rows.c1.push(...step())
    state.chats = [{ id: 'c1', last_active: 12, message_count: 14 }]
    state.read.length = 0
    await again()
    expect(state.read).toEqual([`c1:${TAIL[0]}@0`, `c1:${TAIL[1]}@${TAIL[0]}`])

    // The reply lands.
    state.rows.c1.push(agent('All tidy: 212 files in 9 folders.', 13))
    state.chats = [{ id: 'c1', last_active: 13, message_count: 15 }]
    state.read.length = 0
    expect((await again()).said.c1).toMatchObject({ text: 'All tidy: 212 files in 9 folders.', at: 13_000, by: 'agent' })
    expect(state.read).toEqual([`c1:${TAIL[0]}@0`])
  })

  it('finds what was said under a first look’s worth of steps, and gives up past that', async () => {
    const { state, said } = setup()
    state.chats = [
      { id: 'deep', last_active: 20, message_count: 100 },
      { id: 'deeper', last_active: 10, message_count: 600 },
    ]
    state.rows.deep = [you('Start'), agent('Starting now.'), ...Array.from({ length: 40 }, step).flat()]
    state.rows.deeper = [you('Start'), agent('Starting now.'), ...Array.from({ length: 300 }, step).flat()]
    const answer = await said.answer('h1', 'default')
    expect(answer.said.deep.text).toBe('Starting now.')
    expect(answer.said.deeper).toBeUndefined()
    const pages = TAIL.map((limit, i) => `${limit}@${TAIL.slice(0, i).reduce((a, b) => a + b, 0)}`)
    expect(state.read.filter((r) => r.startsWith('deep:'))).toEqual(pages.map((p) => `deep:${p}`))
    expect(state.read.filter((r) => r.startsWith('deeper:'))).toEqual(pages.map((p) => `deeper:${p}`))
  })

  it('follows a chat whose last messages were taken back', async () => {
    const { state, said, again } = setup()
    state.chats = [{ id: 'c1', last_active: 10, message_count: 4 }]
    state.rows.c1 = [you('a', 1), agent('first', 2), you('b', 3), agent('second', 4)]
    expect((await said.answer('h1', 'default')).said.c1.text).toBe('second')
    // Undo: the last exchange is gone, and the one before it is the last thing said.
    state.rows.c1.length = 2
    state.chats = [{ id: 'c1', last_active: 10, message_count: 2 }]
    expect((await again()).said.c1).toMatchObject({ text: 'first', at: 2000, by: 'agent' })
    // An older Hermes could give a new message the id of one taken back: it's read as itself.
    state.rows.c1.push({ id: 3, role: 'user', content: 'c', timestamp: 5 }, { id: 4, role: 'assistant', content: 'third', timestamp: 6 })
    state.chats = [{ id: 'c1', last_active: 11, message_count: 4 }]
    expect((await again()).said.c1.text).toBe('third')
    // Everything taken back: nothing's said.
    state.rows.c1.length = 0
    state.chats = [{ id: 'c1', last_active: 10, message_count: 0 }]
    expect((await again()).said.c1).toBeUndefined()
  })

  it('goes with a chat that’s deleted, and stays with one that’s archived', async () => {
    const { state, said, again } = setup()
    state.chats = [
      { id: 'c3', last_active: 30, message_count: 2 },
      { id: 'c2', last_active: 20, message_count: 2 },
      { id: 'c1', last_active: 10, message_count: 2 },
    ]
    for (const c of state.chats) state.rows[c.id] = [you('q'), agent(`about ${c.id}`)]
    expect(Object.keys((await said.answer('h1', 'default')).said)).toEqual(['c3', 'c2', 'c1'])

    state.chats = [{ id: 'c3', last_active: 30, message_count: 2 }, { id: 'c2', last_active: 20, message_count: 2, archived: true }]
    state.read.length = 0
    const after = await again()
    expect(Object.keys(after.said).sort()).toEqual(['c2', 'c3'])
    // Archiving a chat isn't a reason to read it again.
    expect(state.read).toEqual([])
  })

  it('keeps every line while Hermes doesn’t answer, and an archived chat’s while its archive doesn’t', async () => {
    const { state, said, again } = setup()
    state.chats = [
      { id: 'c2', last_active: 20, message_count: 2 },
      { id: 'c1', last_active: 10, message_count: 2, archived: true },
    ]
    state.rows.c1 = [you('q'), agent('archived')]
    state.rows.c2 = [you('q'), agent('listed')]
    await said.answer('h1', 'default')

    // (A minute on each time, so every chat is listed again, the archive with them.)
    state.silent.add('archive')
    expect(Object.keys((await again('h1', WHOLE_MS)).said).sort()).toEqual(['c1', 'c2'])
    expect(state.lists.slice(-2).sort()).toEqual([String(LISTED), 'archive'].sort())
    state.silent.add('list')
    expect(Object.keys((await again('h1', WHOLE_MS)).said).sort()).toEqual(['c1', 'c2'])

    // A chat it couldn't read keeps the line it had, and is read once Hermes answers for it.
    state.silent.clear()
    state.chats[0] = { id: 'c2', last_active: 30, message_count: 4 }
    state.rows.c2.push(you('more?'), agent('newer'))
    state.silent.add('c2')
    expect((await again()).said.c2.text).toBe('listed')
    state.silent.clear()
    expect((await again()).said.c2.text).toBe('newer')
  })

  it('keeps every line when Hermes answers with something that isn’t what was asked for', async () => {
    const { state, said, again } = setup()
    state.chats = [
      { id: 'c2', last_active: 20, message_count: 2 },
      { id: 'c1', last_active: 10, message_count: 2, archived: true },
    ]
    state.bot = { id: 'bot', title: 'Bot Chat', message_count: 2 }
    state.rows.c1 = [you('q'), agent('archived')]
    state.rows.c2 = [you('q'), agent('listed')]
    state.rows.bot = [you('q'), agent('from Telegram')]
    await said.answer('h1', 'default')
    const all = ['bot', 'c1', 'c2']
    const kept = async (after = LOOK_MS) => Object.keys((await again('h1', after)).said).sort()

    // A 200 that isn't a list of chats (a proxy's page, an error in JSON's clothes) is no list of none: at a
    // short look, and at a look at every chat.
    state.garbled.add('list')
    expect(await kept()).toEqual(all)
    expect(await kept(WHOLE_MS)).toEqual(all)
    // The same of the archive, and of the main chat's own listing.
    state.garbled.clear()
    state.garbled.add('archive').add('main')
    expect(await kept(WHOLE_MS)).toEqual(all)
    // And a chat that has moved, whose messages come back as something else, keeps the line it had.
    state.garbled.clear()
    state.garbled.add('c2')
    state.rows.c2.push(you('more?'), agent('newer'))
    state.chats[0] = { id: 'c2', last_active: 30, message_count: 4 }
    expect((await again()).said.c2.text).toBe('listed')
    state.garbled.clear()
    expect((await again()).said.c2.text).toBe('newer')
    expect(await kept(WHOLE_MS)).toEqual(all)
  })

  it('counts the main chat Hermes hides, and neither a routine’s runs nor a group’s plumbing', async () => {
    const { state, said, again } = setup()
    state.chats = [
      { id: 'run', title: 'Morning brief · Dec 1 08:00', source: 'cron', last_active: 30, message_count: 2 },
      { id: 'side', title: 'Group: Trip planning', last_active: 20, message_count: 2 },
      { id: 'c1', last_active: 10, message_count: 2 },
    ]
    state.bot = { id: 'bot-old', resolved_id: 'bot', title: 'Bot Chat', message_count: 2 }
    state.rows.run = [you('You are running as a scheduled cron job.'), agent('Two new emails.')]
    state.rows.side = [you('@Atlas where to?'), agent('Lisbon.')]
    state.rows.c1 = [you('q'), agent('In a chat.')]
    state.rows.bot = [you('From Telegram'), agent('Hello from Telegram.')]
    const answer = await said.answer('h1', 'default')
    expect(Object.keys(answer.said).sort()).toEqual(['bot', 'c1'])
    // The main chat first: it leads the app's list.
    expect(state.read[0]).toBe(`bot:${TAIL[0]}@0`)

    // While Hermes doesn't say whether there's a main chat, its line stays; once it says there's none, it goes.
    state.silent.add('main')
    expect((await again()).said.bot.text).toBe('Hello from Telegram.')
    state.silent.clear()
    state.bot = undefined
    expect((await again()).said.bot).toBeUndefined()
  })

  it('keeps to the chats the app lists: the newest, and the newest archived', async () => {
    const { state, said, again } = setup()
    const chat = (n: number, archived = false) => ({ id: `${archived ? 'a' : 'c'}${n}`, last_active: 10_000 - n, message_count: 2, archived })
    state.chats = [...Array.from({ length: LISTED + 20 }, (_, n) => chat(n)), ...Array.from({ length: LISTED + 5 }, (_, n) => chat(n, true))]
    for (const c of state.chats) state.rows[c.id] = [you('q'), agent(`a ${c.id}`)]
    vi.useFakeTimers()
    try {
      const first = said.answer('h1', 'default')
      await vi.advanceTimersByTimeAsync(FIRST_MS)
      await first
      await said.refresh('h1', 'default')
    } finally {
      vi.useRealTimers()
    }
    const all = said.list('h1', 'default').said
    expect(Object.keys(all)).toHaveLength(LISTED * 2)
    expect(all.c0 && all[`c${LISTED - 1}`] && all.a0 && all[`a${LISTED - 1}`]).toBeTruthy()
    expect(all[`c${LISTED}`] ?? all[`a${LISTED}`]).toBeUndefined()

    // A newer chat pushes the oldest out of the window, and its line goes with it.
    state.chats.unshift({ id: 'new', last_active: 20_000, message_count: 2, archived: false })
    state.rows.new = [you('q'), agent('newest')]
    state.read.length = 0
    const after = (await again()).said
    expect(state.read).toEqual([`new:${TAIL[0]}@0`])
    expect(after.new.text).toBe('newest')
    expect(after[`c${LISTED - 1}`]).toBeUndefined()
    expect(Object.keys(after)).toHaveLength(LISTED * 2)
  })

  it('lists only the newest few chats once it knows them all, and the rest again when those aren’t who they were', async () => {
    const { state, said, again } = setup()
    const chat = (n: number) => ({ id: `c${n}`, last_active: 1000 - n, message_count: 2 })
    state.chats = Array.from({ length: 30 }, (_, n) => chat(n))
    for (const c of state.chats) state.rows[c.id] = [you('q'), agent(`a ${c.id}`)]
    await said.answer('h1', 'default')
    await said.refresh('h1', 'default')
    expect(state.lists.sort()).toEqual([String(LISTED), 'archive'].sort())
    expect(Object.keys(said.list('h1', 'default').said)).toHaveLength(30)

    // Nothing moved: the newest dozen are asked for, and that's all.
    state.lists.length = state.read.length = 0
    await again()
    expect(state.lists).toEqual([String(RECENT)])
    expect(state.read).toEqual([])

    // One of them moved, and comes first now: it's read, and nothing further down is listed.
    state.lists.length = 0
    state.rows.c5.push(you('more?'), agent('more'))
    state.chats = [{ id: 'c5', last_active: 2000, message_count: 4 }, ...state.chats.filter((c) => c.id !== 'c5')]
    expect((await again()).said.c5.text).toBe('more')
    expect(state.lists).toEqual([String(RECENT)])
    expect(state.read).toEqual([`c5:${TAIL[0]}@0`])

    // One from further down moved up among them: they aren't the dozen they were, so every chat is listed.
    state.lists.length = state.read.length = 0
    state.rows.c20.push(you('and?'), agent('and this'))
    state.chats = [{ id: 'c20', last_active: 3000, message_count: 4 }, ...state.chats.filter((c) => c.id !== 'c20')]
    expect((await again()).said.c20.text).toBe('and this')
    expect(state.lists.sort()).toEqual([String(LISTED), String(RECENT), 'archive'].sort())
    expect(state.read).toEqual([`c20:${TAIL[0]}@0`])

    // One of the newest deleted: gone at the next look, its line with it.
    state.chats = state.chats.filter((c) => c.id !== 'c5')
    expect((await again()).said.c5).toBeUndefined()

    // One deleted further down isn't missed by anyone; its line goes when every chat is next listed, within a minute.
    state.chats = state.chats.filter((c) => c.id !== 'c29')
    state.lists.length = 0
    expect((await again()).said.c29).toBeTruthy()
    expect(state.lists).toEqual([String(RECENT)])
    expect((await again('h1', WHOLE_MS)).said.c29).toBeUndefined()
  })

  it('lists every chat when all of the newest have moved, since more may have', async () => {
    const { state, said, again } = setup()
    const chat = (n: number, at = 1000 - n, count = 2) => ({ id: `c${n}`, last_active: at, message_count: count })
    state.chats = Array.from({ length: RECENT + 3 }, (_, n) => chat(n))
    for (const c of state.chats) state.rows[c.id] = [you('q'), agent(`a ${c.id}`)]
    await said.answer('h1', 'default')
    await again()

    // Every one of them got a message, the one just past the dozen too.
    for (const c of state.chats) state.rows[c.id].push(you('again?'), agent(`again ${c.id}`))
    state.chats = state.chats.map((c, n) => chat(n, 5000 - n, 4))
    state.lists.length = 0
    const after = (await again()).said
    expect(state.lists.sort()).toEqual([String(LISTED), String(RECENT), 'archive'].sort())
    expect(after[`c${RECENT}`].text).toBe(`again c${RECENT}`)
    expect(Object.values(after).every((line) => line.text.startsWith('again'))).toBe(true)
  })

  it('knows a pinned chat among the newest, wherever it stands', async () => {
    const { state, said, again } = setup()
    const chat = (n: number) => ({ id: `c${n}`, last_active: 1000 - n, message_count: 2, pinned: n === 25 })
    state.chats = Array.from({ length: 30 }, (_, n) => chat(n))
    for (const c of state.chats) state.rows[c.id] = [you('q'), agent(`a ${c.id}`)]
    await said.answer('h1', 'default')
    await said.refresh('h1', 'default')
    // Hermes adds the pinned chat to the short list too: that's no change to it.
    state.lists.length = 0
    await again()
    await again()
    expect(state.lists).toEqual([String(RECENT), String(RECENT)])
  })

  it('bounds waiting looks, lets a current one through and drops the queue on replacement', async () => {
    vi.useFakeTimers()
    try {
      const { state, said } = setup()
      state.slow = 20_000
      const ask = (name: string) => void said.answer('h1', name)
      for (let i = 0; i < 60; i++) ask('agent' + i)
      await vi.advanceTimersByTimeAsync(FIRST_MS + 1)
      expect(state.answering).toBe(4)
      expect(said.held()).toBeLessThanOrEqual(34)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(said.held()).toBe(2)
      ask('visible')
      ask('visible')
      await vi.advanceTimersByTimeAsync(10)
      expect(said.held()).toBe(3)
      said.forget('h1')
      state.slow = 0
      await said.answer('h1', 'new')
      expect(state.listed).toBe(1)
      await vi.advanceTimersByTimeAsync(20_000)
      expect(state.listed).toBe(3)
      expect(said.held()).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('looks at a couple of agents at a time per Hermes, the rest in their turn', async () => {
    vi.useFakeTimers()
    try {
      const { state, said } = setup()
      state.slow = 100
      state.chats = [{ id: 'c1', last_active: 10, message_count: 2 }]
      state.rows.c1 = [you('q'), agent('a')]
      const agents = Array.from({ length: 8 }, (_, n) => `agent${n}`)
      const asked = agents.map((name) => said.answer('h1', name))
      await vi.advanceTimersByTimeAsync(FIRST_MS + 2000)
      // Each look lists the chats and the archive side by side, then reads its one chat.
      expect(state.busiest).toBeLessThanOrEqual(4)
      // (Asked who its agents are once for the eight of them, and it didn't say, so each is looked at; and once more
      // when the first of them is kept, in case another has gone.)
      expect(state.asked).toBe(2)
      for (const answer of await Promise.all(asked)) expect(answer.said.c1.text).toBe('a')
      expect(agents.every((name) => !said.list('h1', name).reading)).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits a moment for a look that’s going on, so a short one answers whole', async () => {
    vi.useFakeTimers()
    try {
      const { state, said } = setup()
      state.chats = [{ id: 'c1', last_active: 10, message_count: 1 }]
      state.rows.c1 = [you('What’s the weather?', 10)]
      await said.answer('h1', 'default')

      // The reply lands; Hermes takes a tenth of a second to list and as long to read.
      state.rows.c1.push(agent('Sunny, 21°.', 11))
      state.chats = [{ id: 'c1', last_active: 11, message_count: 2 }]
      state.slow = 100
      clock += LOOK_MS
      const quick = said.answer('h1', 'default')
      await vi.advanceTimersByTimeAsync(250)
      expect(await quick).toMatchObject({ said: { c1: { text: 'Sunny, 21°.' } }, reading: false })

      // A slow Hermes isn't waited for: what's known is sent, and the app told to ask again.
      state.rows.c1.push(you('And tomorrow?', 12))
      state.chats = [{ id: 'c1', last_active: 12, message_count: 3 }]
      state.slow = 2000
      clock += LOOK_MS
      const slow = said.answer('h1', 'default')
      await vi.advanceTimersByTimeAsync(SETTLE_MS)
      expect(await slow).toMatchObject({ said: { c1: { text: 'Sunny, 21°.' } }, reading: true })
      await vi.advanceTimersByTimeAsync(5000)
      expect(said.list('h1', 'default')).toMatchObject({ said: { c1: { by: 'you' } }, reading: false })
    } finally {
      vi.useRealTimers()
    }
  })

  it('tags an answer by what it says, so the app can tell it has it already', async () => {
    const { state, said, again } = setup()
    state.chats = [{ id: 'c1', last_active: 10, message_count: 2 }]
    state.rows.c1 = [you('a'), agent('first')]
    const first = await said.answer('h1', 'default')
    expect(first.tag).toMatch(/^[0-9a-f]{16}$/)
    expect((await again()).tag).toBe(first.tag)

    // Steps alone change nothing a row shows: the same line, from another reading of the chat, which the tag tells too.
    state.rows.c1.push(...step())
    state.chats = [{ id: 'c1', last_active: 11, message_count: 4 }]
    const stepped = await again()
    expect(stepped.said.c1).toEqual({ ...first.said.c1, v: expect.not.stringMatching(first.said.c1.v!) })
    expect(stepped.tag).not.toBe(first.tag)

    state.rows.c1.push(agent('second'))
    state.chats = [{ id: 'c1', last_active: 12, message_count: 5 }]
    const second = await again()
    expect(second.tag).not.toBe(stepped.tag)

    // The same after a restart, from what was kept.
    said.flush()
    const later = create({ hermes: () => null, file: (id) => join(dir, 'said', `${id}.json`), now: () => clock })
    expect(later.list('h1', 'default')).toEqual({ ...second, reading: false })
  })

  it('says which reading of its chat each line is from: the same again while only the chat’s time moves', async () => {
    const { state, said, again } = setup()
    const row = { id: 'c1', last_active: 10, message_count: 2, transcript_revision: 0, rewind_count: 0 }
    state.chats = [row]
    state.rows.c1 = [you('Hi', 1), agent('Hello!', 2)]
    const first = await said.answer('h1', 'default')
    expect(first.said.c1).toEqual({ text: 'Hello!', at: 2000, by: 'agent', v: '2:0/0' })
    // Hermes moves a waiting chat's time on every minute: read again, and nothing to tell the app.
    state.chats = [{ ...row, last_active: 70 }]
    state.read.length = 0
    expect(await again()).toEqual(first)
    expect(state.read).toHaveLength(1)

    // An exchange more, taken back on another device before this was next asked: the line it had, from a new reading.
    state.chats = [{ ...row, last_active: 90, rewind_count: 1 }]
    const back = await again()
    expect(back.said.c1).toEqual({ ...first.said.c1, v: '2:0/1' })
    expect(back.tag).not.toBe(first.tag)
    // And a message rewritten where it stood.
    state.chats = [{ ...row, last_active: 90, rewind_count: 1, transcript_revision: 1 }]
    expect((await again()).said.c1.v).toBe('2:1/1')
  })

  it('goes by a chat’s time too, for a Hermes that doesn’t count what’s taken back', async () => {
    const { state, said, again } = setup()
    state.chats = [{ id: 'c1', last_active: 10, message_count: 2 }]
    state.rows.c1 = [you('Hi', 1), agent('Hello!', 2)]
    const first = await said.answer('h1', 'default')
    // An exchange more and taken back again leaves the count where it was: only the time says the chat was read anew.
    state.chats = [{ id: 'c1', last_active: 90, message_count: 2 }]
    const back = await again()
    expect(back.said.c1).toEqual({ ...first.said.c1, v: expect.not.stringMatching(first.said.c1.v!) })
    expect(back.tag).not.toBe(first.tag)
  })

  it('waits a few seconds from the end of a slow look before looking again', async () => {
    const { state, said } = setup()
    state.chats = [{ id: 'c1', last_active: 10, message_count: 2 }]
    state.rows.c1 = [you('a'), agent('first')]
    state.takes = LOOK_MS
    await said.answer('h1', 'default')
    const listings = state.listed
    expect((await said.answer('h1', 'default')).reading).toBe(true)
    expect(state.listed).toBe(listings)
    clock += LOOK_MS
    await said.answer('h1', 'default')
    await said.refresh('h1', 'default')
    expect(state.listed).toBe(listings + 1)
  })

  it('is any agent’s, whatever it’s called, and nothing for one nothing’s been said to', async () => {
    const { state, said, file } = setup()
    expect(await said.answer('h1', 'nobody')).toMatchObject({ said: {}, reading: false })
    state.chats = [{ id: 'c1', last_active: 10, message_count: 2 }]
    state.rows.c1 = [you('a'), agent('first')]
    expect((await said.answer('h1', 'constructor')).said.c1.text).toBe('first')
    expect((await said.answer('h1', '__proto__')).said.c1.text).toBe('first')
    said.flush()
    expect(existsSync(file('h1'))).toBe(true)
  })

  it('answers within a moment the first time, and says it’s still reading', async () => {
    vi.useFakeTimers()
    try {
      const { state, said } = setup()
      state.slow = 1000
      state.chats = [
        { id: 'c2', last_active: 20, message_count: 2 },
        { id: 'c1', last_active: 10, message_count: 2 },
      ]
      state.rows.c1 = [you('a'), agent('first')]
      state.rows.c2 = [you('b'), agent('second')]
      const first = said.answer('h1', 'default')
      await vi.advanceTimersByTimeAsync(FIRST_MS)
      expect(await first).toMatchObject({ said: {}, reading: true })
      await vi.advanceTimersByTimeAsync(5000)
      const done = await said.answer('h1', 'default', true)
      expect(done.reading).toBe(false)
      expect(Object.keys(done.said)).toEqual(['c2', 'c1'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('ignores the previous address’s late list of agents, even with the same chat ids and stamps', async () => {
    const first = fakeHermes()
    const second = fakeHermes()
    for (const { state } of [first, second]) state.chats = [{ id: 'c', last_active: 10, message_count: 2 }]
    first.state.rows.c = [you('Hi'), agent('First')]
    second.state.rows.c = [you('Hi'), agent('Second')]
    let current = first.hermes
    const file = () => join(dir, 'lines.json')
    const said = create({ hermes: () => current, file, now: () => clock })
    expect((await said.answer('h', 'default')).said.c.text).toBe('First')
    await said.answer('h', 'another')
    clock += WHOLE_MS
    let release!: () => void
    const waiting = new Promise<void>((done) => (release = done))
    const read = current.read
    current.read = ((path: string, ms: number) => path === '/api/profiles'
      ? waiting.then(() => ({ profiles: [{ name: 'another' }] }))
      : read(path, ms)) as SaidHermes['read']
    await said.answer('h', 'default')
    said.forget('h')
    current = second.hermes
    expect((await said.answer('h', 'default')).said.c.text).toBe('Second')
    release()
    await new Promise((done) => setImmediate(done))
    expect(said.list('h', 'default').said.c.text).toBe('Second')
    said.stop()
    expect(create({ hermes: () => null, file }).list('h', 'default').said.c.text).toBe('Second')
  })

  it('keeps each Hermes’s lines apart', async () => {
    const one = fakeHermes()
    const two = fakeHermes()
    const said = create({ hermes: (id) => (id === 'h1' ? one.hermes : two.hermes), file: (id) => join(dir, 'said', `${id}.json`), now: () => clock })
    one.state.chats = [{ id: 'c1', last_active: 10, message_count: 2 }]
    one.state.rows.c1 = [you('a'), agent('on the first')]
    two.state.chats = [{ id: 'c1', last_active: 10, message_count: 2 }]
    two.state.rows.c1 = [you('a'), agent('on the second')]
    expect((await said.answer('h1', 'default')).said.c1.text).toBe('on the first')
    expect((await said.answer('h2', 'default')).said.c1.text).toBe('on the second')
    said.forget('h2')
    expect(said.list('h1', 'default').said.c1.text).toBe('on the first')
    expect(said.list('h2', 'default').said).toEqual({})
  })

  it('is kept between restarts, readable only by Murmur, and goes with its Hermes', async () => {
    const { state, said, file } = setup()
    state.chats = [{ id: 'c1', last_active: 10, message_count: 2 }]
    state.rows.c1 = [you('a'), agent('first')]
    await said.answer('h1', 'default')
    said.flush()
    if (process.platform !== 'win32') expect(statSync(file('h1')).mode & 0o777).toBe(0o600)

    // After a restart nothing is read again until a chat moves.
    const { state: next, hermes } = fakeHermes()
    next.chats = state.chats
    next.rows = state.rows
    const later = create({ hermes: () => hermes, file, now: () => clock })
    expect((await later.answer('h1', 'default')).said.c1.text).toBe('first')
    await later.refresh('h1', 'default')
    expect(next.lists.sort()).toEqual([String(LISTED), 'archive'].sort())
    expect(next.read).toEqual([])

    later.forget('h1')
    expect(existsSync(file('h1'))).toBe(false)
    expect(later.list('h1', 'default').said).toEqual({})
  })

  it('reads every chat again when what was kept is an older reading of them', async () => {
    const { state, said, file } = setup()
    state.chats = [{ id: 'c1', last_active: 10, message_count: 2 }]
    state.rows.c1 = [you('a'), agent('first')]
    await said.answer('h1', 'default')
    said.flush()
    // Kept by a Murmur that read chats another way.
    const kept = JSON.parse(readFileSync(file('h1'), 'utf8'))
    kept.agents.default.chats.c1.said.text = 'as it read then'
    writeFileSync(file('h1'), JSON.stringify({ ...kept, reading: kept.reading - 1 }))

    const { state: next, hermes } = fakeHermes()
    next.chats = state.chats
    next.rows = state.rows
    const later = create({ hermes: () => hermes, file, now: () => clock })
    expect((await later.answer('h1', 'default')).said.c1.text).toBe('first')
    expect(next.read).toEqual(['c1:6@0'])
  })

  it('isn’t written back for a Hermes removed while it was being looked at', async () => {
    vi.useFakeTimers()
    try {
      const { state, said, file } = setup()
      state.slow = 5000
      state.chats = [{ id: 'c1', last_active: 10, message_count: 2 }]
      state.rows.c1 = [you('a'), agent('first')]
      const first = said.answer('h1', 'default')
      await vi.advanceTimersByTimeAsync(FIRST_MS)
      await first
      said.forget('h1')
      expect(said.list('h1', 'default').reading).toBe(false)
      await vi.advanceTimersByTimeAsync(20_000)
      said.flush()
      expect(existsSync(file('h1'))).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('has nothing to say for a Hermes that’s gone', async () => {
    const { said } = setup()
    expect(await said.answer('gone', 'default')).toMatchObject({ said: {}, reading: false })
  })
})

describe('a chat Hermes changed where it stood', () => {
  it('reads the newest messages as they stand: a reply left blank is filled in later, in place', async () => {
    const { state, said, again } = setup()
    state.chats = [{ id: 'c1', last_active: 10, message_count: 2 }]
    state.rows.c1 = [you('What’s the weather?', 9), agent('', 10)]
    expect((await said.answer('h1', 'default')).said.c1).toMatchObject({ text: 'What’s the weather?', by: 'you' })
    // The same message, with the same id and time: only the chat's last activity says anything happened.
    state.rows.c1[1] = { ...state.rows.c1[1], content: 'Sunny, 21°.' }
    state.chats = [{ id: 'c1', last_active: 11, message_count: 2 }]
    expect((await again()).said.c1).toMatchObject({ text: 'Sunny, 21°.', at: 10_000, by: 'agent' })
  })

  it('follows a message taken out from under the newest, which is as it was', async () => {
    const { state, said, again } = setup()
    state.chats = [{ id: 'c1', last_active: 10, message_count: 4 }]
    state.rows.c1 = [you('Tidy my downloads', 1), agent('On it.', 2), ...step()]
    expect((await said.answer('h1', 'default')).said.c1.text).toBe('On it.')
    state.rows.c1.splice(1, 1)
    state.chats = [{ id: 'c1', last_active: 11, message_count: 3 }]
    expect((await again()).said.c1).toMatchObject({ text: 'Tidy my downloads', at: 1000, by: 'you' })
  })

  it('reads a chat again when Hermes counts a message rewritten or taken back, though nothing else about it moved', async () => {
    const { state, said, again } = setup()
    const row = { id: 'c1', last_active: 10, message_count: 2, transcript_revision: 0, rewind_count: 0 }
    state.chats = [row]
    state.rows.c1 = [you('What size furnace filter?', 9), agent('It takes a 16×20×1 filter.', 10)]
    expect((await said.answer('h1', 'default')).said.c1.text).toBe('It takes a 16×20×1 filter.')

    state.rows.c1[1] = { ...state.rows.c1[1], content: 'It takes a 16×25×1 filter.' }
    state.chats = [{ ...row, transcript_revision: 1 }]
    expect((await again()).said.c1.text).toBe('It takes a 16×25×1 filter.')

    // The reply taken back and another given: as many messages as before, at the same time.
    state.rows.c1 = [state.rows.c1[0], agent('Measure the old one to be sure.', 10)]
    state.chats = [{ ...row, transcript_revision: 1, rewind_count: 1 }]
    expect((await again()).said.c1.text).toBe('Measure the old one to be sure.')

    // Nothing counted since: the list is all that's asked for.
    state.read.length = 0
    await again()
    expect(state.read).toEqual([])
  })

  it.each(['rewind', 'shrink', 'append'])('only carries words past three pages of steps on an append (%s)', async (change) => {
    const { state, said, again, file } = setup()
    const steps = Array.from({ length: 127 }, step).flat()
    const rows = [you('Start'), ...(change === 'append' ? [] : steps), you('More'), agent('Last reply')]
    state.rows.c1 = rows
    const row = { id: 'c1', message_count: rows.length, rewind_count: 0 }
    state.chats = [row]
    expect((await said.answer('h1', 'default')).said.c1.text).toBe('Last reply')
    if (change === 'append') rows.push(...steps)
    else rows.splice(-2)
    if (change === 'rewind') row.rewind_count++
    else row.message_count = rows.length
    state.read.length = 0
    const expected = change === 'append' ? 'Last reply' : undefined
    expect((await again()).said.c1?.text).toBe(expected)
    expect(state.read).toHaveLength(TAIL.length)
    said.stop()
    const restarted = create({ hermes: () => null, file })
    expect(restarted.list('h1', 'default').said.c1?.text).toBe(expected)
  })

  it('reads back past a run of steps to a message rewritten under them, once Hermes says one was', async () => {
    const { state, said, again } = setup()
    const row = { id: 'c1', last_active: 10, message_count: 10, transcript_revision: 0, rewind_count: 0 }
    state.chats = [row]
    // The reply came through blank, and the agent went on working.
    state.rows.c1 = [you('Tidy my downloads', 9), agent('', 10), ...Array.from({ length: 4 }, step).flat()]
    expect((await said.answer('h1', 'default')).said.c1.by).toBe('you')

    // More steps, and nothing rewritten: reading stops where the last look began.
    state.rows.c1.push(...step())
    state.chats = [{ ...row, last_active: 11, message_count: 12 }]
    expect((await again()).said.c1.by).toBe('you')

    // The blank reply is filled in, where it stands, a page and more under the newest message.
    state.rows.c1[1] = { ...state.rows.c1[1], content: 'On it, this will take a while.' }
    state.chats = [{ ...row, last_active: 11, message_count: 12, transcript_revision: 1 }]
    state.read.length = 0
    expect((await again()).said.c1).toMatchObject({ text: 'On it, this will take a while.', at: 10_000, by: 'agent' })
    expect(state.read).toEqual([`c1:${TAIL[0]}@0`, `c1:${TAIL[1]}@${TAIL[0]}`])
  })

  it('reads the main chat’s newest messages whenever every chat is listed: its row doesn’t count rewrites', async () => {
    const { state, said, again } = setup()
    state.chats = [{ id: 'c1', last_active: 10, message_count: 2, transcript_revision: 0, rewind_count: 0 }]
    state.rows.c1 = [you('q'), agent('In a chat.')]
    state.bot = { id: 'bot', title: 'Bot Chat', message_count: 2 }
    state.rows.bot = [you('From Telegram', 1), agent('', 2)]
    expect((await said.answer('h1', 'default')).said.bot.by).toBe('you')

    // Filled in where it stood. Nothing about its row has moved, so a short look leaves it be,
    state.rows.bot[1] = { ...state.rows.bot[1], content: 'Hello from Telegram.' }
    state.read.length = 0
    expect((await again()).said.bot.by).toBe('you')
    expect(state.read).toEqual([])
    // and the next look at every chat reads it, and only it.
    expect((await again('h1', WHOLE_MS)).said.bot).toMatchObject({ text: 'Hello from Telegram.', at: 2000, by: 'agent' })
    expect(state.read).toEqual([`bot:${TAIL[0]}@0`])
  })

  it('takes Hermes’s word for how a page is ordered, and tells an older Hermes’s from its rows', async () => {
    const { state, said } = setup()
    state.chats = [{ id: 'c1', last_active: 10, message_count: 2 }]
    // Reading order, Hermes says, whatever the ids and times of the rows make it look like.
    state.order = 'latest'
    state.rows.c1 = [
      { id: 9, role: 'user', content: 'Asked first', timestamp: 5 },
      { id: 3, role: 'assistant', content: 'Answered last', timestamp: 4 },
    ]
    expect((await said.answer('h1', 'default')).said.c1.text).toBe('Answered last')

    // An older Hermes said nothing, and gave its latest pages newest first.
    const older = fakeHermes()
    older.state.backwards = true
    older.state.chats = [{ id: 'c1', last_active: 10, message_count: 2 }]
    older.state.rows.c1 = [you('Asked first', 4), agent('Answered last', 5)]
    const from = create({ hermes: () => older.hermes, file: (id) => join(dir, 'said', `older-${id}.json`), now: () => clock })
    expect((await from.answer('h1', 'default')).said.c1.text).toBe('Answered last')
  })
})

describe('a look that finds nothing changed', () => {
  it('tries the only archived chat again once its messages can be read', async () => {
    const { state, said, again } = setup()
    state.chats = [{ id: 'filed', message_count: 2, archived: true }]
    state.rows.filed = [you('Book?'), agent('Booked')]
    state.silent.add('filed')
    expect((await said.answer('h1', 'default')).said.filed).toBeUndefined()
    state.silent.clear()
    expect((await again()).said.filed?.text).toBe('Booked')
  })

  it('keeps trying the main chat even when its first two readings failed', async () => {
    const { state, said, again } = setup()
    state.bot = { id: 'bot', title: 'Bot Chat', message_count: 1 }
    state.rows.bot = [you('Question')]
    state.silent.add('bot')
    await said.answer('h1', 'default')
    expect((await again()).said.bot).toBeUndefined()
    state.silent.clear()
    expect((await again()).said.bot?.text).toBe('Question')
  })

  it.each([false, true])('leaves a dozen group chats alone (older conversation: %s)', async (older) => {
    const { state, said, again } = setup()
    state.chats = Array.from({ length: RECENT }, (_, i) => ({ id: String(i), title: 'Group: Trip', message_count: 2 }))
    if (older) {
      state.chats.push({ id: 'old', message_count: 2 })
      state.rows.old = [you('Hi'), agent('Hello')]
    }
    await said.answer('h1', 'default')
    state.lists.length = 0
    await again()
    await again()
    expect(state.lists).toEqual([String(RECENT), String(RECENT)])
    state.chats.unshift({ id: 'new', message_count: 1 })
    state.rows.new = [you('New')]
    expect((await again()).said.new.text).toBe('New')
  })

  it('lists once on a full look and finds a new main chat even when the short list is unchanged', async () => {
    const { state, said, again } = setup()
    state.chats = [{ id: 'c1', message_count: 1 }]
    state.rows.c1 = [you('First')]
    await said.answer('h1', 'default')
    expect(state.lists.sort()).toEqual([String(LISTED), 'archive'])
    await again()
    // Renaming a hidden conversation doesn't change the list or its tag.
    state.bot = { id: 'bot', title: 'Bot Chat', message_count: 2 }
    state.rows.bot = [you('Question'), agent('Answer')]
    const found = await again()
    expect(state.same).toBe(1)
    expect(found.said.bot?.text).toBe('Answer')
    expect(state.peeks).toBe(3)
    state.bot = undefined
    expect((await again()).said.bot).toBeUndefined()
  })

  it('checks for a main chat again if Hermes couldn’t say whether there was one', async () => {
    const { state, said, again } = setup()
    state.silent.add('main')
    await said.answer('h1', 'default')
    await again()
    state.silent.delete('main')
    state.bot = { id: 'bot', title: 'Bot Chat', message_count: 1 }
    state.rows.bot = [you('Here')]
    expect((await again()).said.bot?.text).toBe('Here')
  })

  it('asks for the short list by the tag Hermes gave it, so one that hasn’t changed isn’t sent again', async () => {
    const { state, said, again } = setup()
    const chat = (n: number) => ({ id: `c${n}`, last_active: 1000 - n, message_count: 2 })
    state.chats = Array.from({ length: 30 }, (_, n) => chat(n))
    for (const c of state.chats) state.rows[c.id] = [you('q'), agent(`a ${c.id}`)]
    await said.answer('h1', 'default')
    await said.refresh('h1', 'default')

    // The first short look gets its own tag, the next uses it.
    expect(state.lists.sort()).toEqual([String(LISTED), 'archive'].sort())
    state.lists.length = state.read.length = 0
    await again()
    await again()
    expect(state.same).toBe(1)
    expect(state.lists).toEqual([String(RECENT), String(RECENT)])
    expect(state.read).toEqual([])
    // A full look neither needs the dozen nor loses its tag.
    await again('h1', WHOLE_MS)
    expect(state.lists.sort()).toEqual([String(LISTED), String(RECENT), String(RECENT), 'archive'].sort())
    await again()
    expect(state.same).toBe(2)

    // A chat moves: the list is another list, and comes whole.
    state.rows.c5.push(you('more?'), agent('more'))
    state.chats = [{ id: 'c5', last_active: 2000, message_count: 4 }, ...state.chats.filter((c) => c.id !== 'c5')]
    expect((await again()).said.c5.text).toBe('more')
    expect(state.same).toBe(2)
    await again()
    expect(state.same).toBe(3)
  })

  it('still reads a chat it couldn’t read last time, from the list as it was', async () => {
    const { state, said, again } = setup()
    state.chats = [
      { id: 'c2', last_active: 20, message_count: 2 },
      { id: 'c1', last_active: 10, message_count: 2 },
    ]
    state.rows.c1 = [you('q'), agent('first')]
    state.rows.c2 = [you('q'), agent('second')]
    await said.answer('h1', 'default')
    state.rows.c2.push(you('more?'), agent('newer'))
    state.chats[0] = { id: 'c2', last_active: 30, message_count: 4 }
    state.silent.add('c2')
    expect((await again()).said.c2.text).toBe('second')
    // The list hasn't changed since, and isn't sent again; the chat it showed to have moved is read all the same.
    state.silent.clear()
    expect((await again()).said.c2.text).toBe('newer')
    expect(state.same).toBe(1)
  })

  it('gets every list whole from a Hermes that doesn’t tag them', async () => {
    const { state, said, again } = setup()
    state.tags = false
    state.chats = [{ id: 'c1', last_active: 10, message_count: 2 }]
    state.rows.c1 = [you('q'), agent('first')]
    await said.answer('h1', 'default')
    await again()
    state.rows.c1.push(you('more?'), agent('second'))
    state.chats = [{ id: 'c1', last_active: 20, message_count: 4 }]
    expect((await again()).said.c1.text).toBe('second')
    expect(state.same).toBe(0)
  })
})

describe('words that were deleted', () => {
  const three = (state: ReturnType<typeof fakeHermes>['state']) => {
    state.chats = [
      { id: 'c3', last_active: 30, message_count: 2 },
      { id: 'c2', last_active: 20, message_count: 2 },
      { id: 'c1', last_active: 10, message_count: 2 },
    ]
    for (const c of state.chats) state.rows[c.id] = [you('q'), agent(`about ${c.id}`)]
  }

  it('leave the disk at once with a chat the app deleted', async () => {
    const { state, said, file } = setup()
    three(state)
    const before = await said.answer('h1', 'default')
    said.flush()
    expect(readFileSync(file('h1'), 'utf8')).toContain('about c2')

    said.drop('h1', 'default', 'c2')
    // Written there and then, not when the next save comes round.
    expect(readFileSync(file('h1'), 'utf8')).not.toContain('about c2')
    const after = said.list('h1', 'default')
    expect(Object.keys(after.said)).toEqual(['c3', 'c1'])
    expect(after.tag).not.toBe(before.tag)
    // One it never had is nothing to do.
    said.drop('h1', 'default', 'never')
    said.drop('h1', 'nobody')
    expect(said.list('h1', 'default').tag).toBe(after.tag)
  })

  it('finishes a pending removal on disk even if the listing saw the deletion first', async () => {
    const { state, said, again, file } = setup()
    three(state)
    await said.answer('h1', 'default')
    said.flush()
    state.chats = state.chats.filter((chat) => chat.id !== 'c2')
    expect((await again('h1', WHOLE_MS)).said.c2).toBeUndefined()
    expect(readFileSync(file('h1'), 'utf8')).toContain('about c2')
    expect(said.drop('h1', 'default', 'c2')).toBe(true)
    expect(readFileSync(file('h1'), 'utf8')).not.toContain('about c2')
    expect(readFileSync(file('h1'), 'utf8')).toContain('about c1')
  })

  it('removes words even from a file too old to show after a restart', async () => {
    const { state, said, file } = setup()
    three(state)
    await said.answer('h1', 'default')
    said.stop()
    const kept = JSON.parse(readFileSync(file('h1'), 'utf8'))
    writeFileSync(file('h1'), JSON.stringify({ ...kept, reading: SAID_READING - 1 }))
    const restarted = setup().said
    expect(restarted.list('h1', 'default').said.c2).toBeUndefined()
    expect(restarted.drop('h1', 'default', 'c2')).toBe(true)
    expect(readFileSync(file('h1'), 'utf8')).not.toContain('about c2')
  })

  it('leave the disk at once with an agent the app deleted', async () => {
    const { state, said, file } = setup()
    three(state)
    await said.answer('h1', 'default')
    await said.answer('h1', 'ada')
    said.flush()
    said.drop('h1', 'ada')
    const kept = JSON.parse(readFileSync(file('h1'), 'utf8')) as { agents: Record<string, unknown> }
    expect(Object.keys(kept.agents)).toEqual(['default'])
    expect(said.list('h1', 'ada').said).toEqual({})
    expect(Object.keys(said.list('h1', 'default').said)).toHaveLength(3)
  })

  it('aren’t brought back by a look that was reading the chat as it went', async () => {
    vi.useFakeTimers()
    try {
      const { state, said, file } = setup()
      state.slow = 300
      three(state)
      const first = said.answer('h1', 'default')
      // Listed, and its chats being read, when one of them is deleted.
      await vi.advanceTimersByTimeAsync(450)
      state.chats = state.chats.filter((c) => c.id !== 'c2')
      said.drop('h1', 'default', 'c2')
      await vi.advanceTimersByTimeAsync(5000)
      await first
      said.flush()
      expect(Object.keys(said.list('h1', 'default').said)).toEqual(['c3', 'c1'])
      expect(readFileSync(file('h1'), 'utf8')).not.toContain('about c2')

      // Nor is an agent's lot, deleted while its first look was going on.
      const other = said.answer('h1', 'ada')
      await vi.advanceTimersByTimeAsync(450)
      said.drop('h1', 'ada')
      await vi.advanceTimersByTimeAsync(5000)
      await other
      said.flush()
      expect(said.list('h1', 'ada').said).toEqual({})
      expect(Object.keys((JSON.parse(readFileSync(file('h1'), 'utf8')) as { agents: object }).agents)).toEqual(['default'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('go when Hermes no longer has their agent: it’s asked who its agents are as another’s chats are listed', async () => {
    const { state, said, file } = setup()
    three(state)
    state.agents = ['default', 'ada']
    await said.answer('h1', 'default')
    await said.answer('h1', 'ada')
    said.flush()
    expect(Object.keys(said.list('h1', 'ada').said)).toHaveLength(3)

    // Deleted in Hermes's own app: nobody asks about it again.
    state.agents = ['default']
    clock += WHOLE_MS
    await said.answer('h1', 'default')
    await said.refresh('h1', 'default')
    await new Promise((done) => setTimeout(done))
    expect(said.list('h1', 'ada').said).toEqual({})
    expect(Object.keys((JSON.parse(readFileSync(file('h1'), 'utf8')) as { agents: object }).agents)).toEqual(['default'])
  })

  it('go at once when a look meets an agent Hermes no longer has', async () => {
    const { state, said, file } = setup()
    three(state)
    state.agents = ['default', 'ada']
    await said.answer('h1', 'ada')
    said.flush()
    state.agents = ['default']
    clock += LOOK_MS
    expect((await said.answer('h1', 'ada')).said).toEqual({})
    expect(readFileSync(file('h1'), 'utf8')).not.toContain('about c2')
  })

  it('stay while Hermes doesn’t say who its agents are', async () => {
    const { state, said } = setup()
    three(state)
    await said.answer('h1', 'default')
    await said.answer('h1', 'ada')
    // (No list of agents from this one, and an empty one is no list to go by.)
    clock += WHOLE_MS
    await said.answer('h1', 'default')
    await said.refresh('h1', 'default')
    await new Promise((done) => setTimeout(done))
    expect(Object.keys(said.list('h1', 'ada').said)).toHaveLength(3)
  })

  it('leave nothing kept for an agent whose chats have all gone', async () => {
    const { state, said, again, file } = setup()
    three(state)
    await said.answer('h1', 'default')
    state.chats = []
    expect((await again('h1', WHOLE_MS)).said).toEqual({})
    said.flush()
    expect(JSON.parse(readFileSync(file('h1'), 'utf8'))).toEqual({ reading: SAID_READING, agents: {} })
  })
})

describe('what can go wrong around it', () => {
  it('reads a damaged kept file as far as it’s sound, and the rest again from Hermes', async () => {
    const { state, hermes } = fakeHermes()
    const file = (id: string) => join(dir, 'said', `${id}.json`)
    mkdirSync(join(dir, 'said'), { recursive: true })
    const line = { text: 'As it was kept', at: 10_000, by: 'agent' }
    writeFileSync(
      file('h1'),
      JSON.stringify({
        reading: SAID_READING,
        agents: {
          default: {
            main: 5,
            chats: {
              c1: { seen: '10:2:/', top: '2@2', said: line },
              c2: null,
              c3: { seen: '20:2:/', said: { text: 5, at: 1, by: 'agent' } },
              c4: { seen: 7, said: line },
              c5: [line],
              c6: { seen: '1:2:/', said: { ...line, at: 'yesterday' } },
              c7: { seen: '1:2:/', said: { ...line, by: 'someone' } },
              c8: { seen: '1:2:/', said: 'A line' },
            },
          },
          ada: [],
          basil: null,
          quill: { chats: [line] },
          'not a name': { chats: { c1: { seen: '10:2:/', said: line } } },
        },
      }),
    )
    const said = create({ hermes: () => hermes, file, now: () => clock })
    expect(said.list('h1', 'default')).toMatchObject({ said: { c1: line }, reading: false })
    expect(Object.keys(said.list('h1', 'default').said)).toEqual(['c1'])
    for (const name of ['ada', 'basil', 'quill', 'not a name']) expect(said.list('h1', name).said).toEqual({})

    // What wasn't sound is read again; what was isn't.
    state.chats = [
      { id: 'c3', last_active: 20, message_count: 2 },
      { id: 'c1', last_active: 10, message_count: 2 },
    ]
    state.rows.c1 = [you('q'), agent('As Hermes has it')]
    state.rows.c3 = [you('q'), agent('Read again')]
    const answer = await said.answer('h1', 'default')
    expect(answer.said).toEqual({ c1: { ...line, v: '10:2:/' }, c3: { text: 'Read again', at: 2000, by: 'agent', v: '20:2:/' } })
    expect(state.read).toEqual([`c3:${TAIL[0]}@0`])
  })

  it('serves nothing from a kept file that’s longer than a line can be', async () => {
    const { hermes } = fakeHermes()
    const file = (id: string) => join(dir, 'said', `${id}.json`)
    mkdirSync(join(dir, 'said'), { recursive: true })
    const chat = (text: string) => ({ seen: '10:2:/', said: { text, at: 10_000, by: 'agent' } })
    // As long as a line gets, a file by a long name of its own, megabytes of text, megabytes of nothing to see.
    const longest = `${'A sentence of words. '.repeat(7).trim().slice(0, SAID_LENGTH)}…`
    const named = `${'a'.repeat(250)}.pdf`
    writeFileSync(
      file('h1'),
      JSON.stringify({
        reading: SAID_READING,
        agents: { default: { chats: { c1: chat(longest), c2: chat(named), c3: chat('word '.repeat(600_000)), c4: chat('\u200b'.repeat(3_000_000)) } } },
      }),
    )
    const lines = create({ hermes: () => hermes, file, now: () => clock }).list('h1', 'default').said
    expect(lines.c1.text).toBe(longest)
    expect(lines.c2.text).toBe(named)
    expect(lines.c3.text).toMatch(/^(word )+word…$/)
    expect([...lines.c3.text].length).toBeLessThanOrEqual(SAID_MOST + 1)
    // Nothing to see is no line: the chat is read again.
    expect(lines.c4).toBeUndefined()
  })

  it('reads a kept file that isn’t one as nothing kept', async () => {
    const file = (id: string) => join(dir, 'said', `${id}.json`)
    mkdirSync(join(dir, 'said'), { recursive: true })
    const { hermes } = fakeHermes()
    for (const [n, kept] of ['[]', '"lines"', 'null', '{"reading":1,"agents":[]}', `{"reading":${SAID_READING}`, '{"agents":{"default":null}}'].entries()) {
      writeFileSync(file(`h${n}`), kept)
      const said = create({ hermes: () => hermes, file, now: () => clock })
      expect(said.list(`h${n}`, 'default')).toMatchObject({ said: {}, reading: false })
    }
  })

  it('stops for good: no look begins after it, and nothing is written after it', async () => {
    vi.useFakeTimers()
    try {
      const { state, said, file } = setup()
      state.slow = 200
      state.chats = Array.from({ length: 6 }, (_, i) => ({ id: `c${i}`, last_active: 60 - i, message_count: 2 }))
      for (const c of state.chats) state.rows[c.id] = [you('q'), agent(`a ${c.id}`)]
      void said.answer('h1', 'default')
      // Three of its chats read, three being read, and it's asked once more: a look would follow this one.
      await vi.advanceTimersByTimeAsync(450)
      void said.answer('h1', 'default')
      said.stop()
      const written = readFileSync(file('h1'), 'utf8')
      expect(Object.keys((JSON.parse(written) as { agents: { default: { chats: object } } }).agents.default.chats)).toHaveLength(3)
      const asked = state.lists.length

      clock += LOOK_MS * 4
      await vi.advanceTimersByTimeAsync(LOOK_MS * 4)
      expect(readFileSync(file('h1'), 'utf8')).toBe(written)
      expect(state.lists).toHaveLength(asked)
      // Asked after it, it says what it knew and looks for nothing.
      expect(Object.keys((await said.answer('h1', 'default')).said)).toHaveLength(3)
      await said.refresh('h1', 'default')
      said.drop('h1', 'default')
      said.flush()
      expect(state.lists).toHaveLength(asked)
      expect(readFileSync(file('h1'), 'utf8')).toBe(written)
    } finally {
      vi.useRealTimers()
    }
  })

  it('spends no look on a name that matches no agent, and holds nothing for it', async () => {
    const { state, said } = setup()
    state.agents = ['default']
    state.chats = [{ id: 'c1', last_active: 10, message_count: 2 }]
    state.rows.c1 = [you('q'), agent('a')]
    await said.answer('h1', 'default')
    expect(said.held()).toBe(1)
    const [lists, asked] = [state.lists.length, state.asked]
    clock += LOOK_MS

    // One made-up name asked twenty times, then thousands of them: Hermes says who its agents are, once, and
    // that answers for them all. No list of chats is asked for, nothing waits its turn, nothing is held.
    for (let n = 0; n < 20; n++) expect(await said.answer('h1', 'nobody')).toEqual({ said: {}, reading: false, tag: expect.any(String) })
    const flood = await Promise.all(Array.from({ length: 5000 }, (_, n) => said.answer('h1', `nobody${n}`)))
    expect(flood.every((answer) => !answer.reading && !Object.keys(answer.said).length)).toBe(true)
    expect(state.lists).toHaveLength(lists)
    expect(state.asked).toBe(asked + 1)
    expect(said.held()).toBe(1)

    // An agent made since then is found: for a name it lacks, Hermes's list stands only a few seconds.
    state.agents.push('ada')
    expect((await said.answer('h1', 'ada')).said).toEqual({})
    clock += LOOK_MS
    expect((await said.answer('h1', 'ada')).said.c1.text).toBe('a')
    // And its own agents go on being looked at without Hermes being asked who they are.
    const now = state.asked
    clock += LOOK_MS
    await said.answer('h1', 'default')
    await said.refresh('h1', 'default')
    expect(state.asked).toBe(now)
  })

  it('looks, where Hermes doesn’t say who its agents are, and lets go of what a name that matches none left', async () => {
    const { state, said } = setup()
    state.chats = [{ id: 'c1', last_active: 10, message_count: 2 }]
    state.rows.c1 = [you('q'), agent('a')]
    await said.answer('h1', 'default')
    // An older Hermes lists no chats for such a name and says no more: what's held for it goes within a couple of minutes.
    state.chats = []
    for (let n = 0; n < 40; n++) await said.answer('h1', `noone${n}`)
    expect(said.held()).toBe(41)
    clock += WHOLE_MS + 1
    await said.answer('h1', 'noone0')
    expect(said.held()).toBeLessThanOrEqual(2)
  })
})


describe('asked for and told over the wire', () => {
  // The same Hermes, answering over HTTP as a real one does: its lists tagged, a list it has sent before a 304.
  let fake: ReturnType<typeof fakeHermes>
  let hermes: http.Server
  let url: string
  let murmur: RunningServer | undefined
  /** Every request Hermes got, with the tag it was told. */
  let got: { path: string; have?: string; status: number }[]

  beforeEach(async () => {
    fake = fakeHermes()
    fake.state.agents = ['default', 'ada']
    fake.state.chats = [
      { id: 'c3', last_active: 30, message_count: 2 },
      { id: 'c2', last_active: 20, message_count: 2 },
      { id: 'c1', last_active: 10, message_count: 2 },
    ]
    for (const c of fake.state.chats) fake.state.rows[c.id] = [you('q'), agent(`about ${c.id}`)]
    got = []
    hermes = http.createServer(async (req, res) => {
      const path = req.url ?? ''
      const have = req.headers['if-none-match']
      const send = (status: number, body?: unknown, tag?: string) => {
        got.push({ path, have, status })
        res.writeHead(status, { 'content-type': 'application/json', ...(tag && { etag: tag }) })
        res.end(body === undefined ? undefined : JSON.stringify(body))
      }
      if (path.startsWith('/api/status')) return send(200, { version: '1.0.0', auth_required: true })
      if (path.startsWith('/api/sessions?')) {
        const listed = (await fake.hermes.readTagged(path, have)) as { body?: unknown; tag?: string; same?: true; gone?: true } | null
        if (!listed) return send(503, {})
        if (listed.gone) return send(404, { detail: 'Profile does not exist.' })
        return listed.same ? send(304) : send(200, listed.body, listed.tag)
      }
      const body = await fake.hermes.read(path)
      return body ? send(200, body) : send(503, {})
    })
    await new Promise<void>((done) => hermes.listen(0, '127.0.0.1', done))
    url = `http://127.0.0.1:${(hermes.address() as AddressInfo).port}`
  })
  afterEach(async () => {
    await murmur?.close()
    murmur = undefined
    hermes.closeAllConnections()
    await new Promise((done) => hermes.close(done))
  })

  const start = async (env: Record<string, string> = {}) =>
    (murmur = await startServer({ port: 0, host: '127.0.0.1', dataDir: dir, env: { HERMES_URL: url, HERMES_TOKEN: 'a-token-for-the-fake-hermes', ...env } }))
  /** From the app's own page, unless `origin` says another. */
  const ask = (method: string, path: string, origin = murmur!.url) => fetch(`${murmur!.url}${path}`, { method, headers: { origin } })
  /** What's on the disk now. */
  const onDisk = () => {
    const folder = join(dir, 'said')
    return existsSync(folder) ? readdirSync(folder).map((name) => readFileSync(join(folder, name), 'utf8')).join('\n') : ''
  }
  type Lines = { said: Record<string, { text: string }>; reading: boolean }
  const lines = async (agent = 'default') => (await (await ask('GET', `/murmur/said?agent=${agent}`)).json()) as Lines

  it('reads a list Hermes tags, and is told in a few bytes when it hasn’t changed', async () => {
    const client = createHermes({ id: 'h1', name: 'Hermes', url, source: 'saved', token: 'a-token-for-the-fake-hermes' })
    const path = '/api/sessions?profile=default&limit=12&order=recent&exclude_sources=cron'
    const first = (await client.readTagged<{ sessions: ChatRow[] }>(path)) as { body: { sessions: ChatRow[] }; tag?: string }
    expect(first.body.sessions.map((c) => c.id)).toEqual(['c3', 'c2', 'c1'])
    expect(first.tag).toMatch(/^"[0-9a-f]{64}"$/)
    expect(await client.readTagged(path, first.tag)).toEqual({ same: true })
    expect(got.at(-1)).toMatchObject({ have: first.tag, status: 304 })
    // Changed since: the list again, under its new tag.
    fake.state.chats[0].message_count = 4
    const next = (await client.readTagged<{ sessions: ChatRow[] }>(path, first.tag)) as { body: { sessions: ChatRow[] }; tag?: string }
    expect(next.body.sessions[0].message_count).toBe(4)
    expect(next.tag).not.toBe(first.tag)
    // No such agent is an answer; no answer isn't one.
    expect(await client.readTagged('/api/sessions?profile=nobody&limit=12&exclude_sources=cron')).toEqual({ gone: true })
    fake.state.silent.add('list')
    expect(await client.readTagged(path, next.tag)).toBeNull()
    // A Hermes that tags nothing just answers.
    fake.state.silent.clear()
    fake.state.tags = false
    expect(await client.readTagged(path, next.tag)).toMatchObject({ body: { sessions: expect.any(Array) }, tag: undefined })
  })

  it('answers with each chat’s line, and drops one from the disk the moment it’s told the chat was deleted', async () => {
    await start()
    const first = await lines()
    expect(first.reading).toBe(false)
    expect(Object.fromEntries(Object.entries(first.said).map(([id, line]) => [id, line.text]))).toEqual({ c3: 'about c3', c2: 'about c2', c1: 'about c1' })

    const dropped = await ask('DELETE', '/murmur/said?agent=default&chat=c2')
    expect([dropped.status, await dropped.json()]).toEqual([200, { ok: true }])
    // Written already, with no look and no wait between.
    expect(onDisk()).toContain('about c1')
    expect(onDisk()).not.toContain('about c2')

    // And every line of an agent's, told the agent was.
    const all = await ask('DELETE', '/murmur/said?agent=default')
    expect([all.status, await all.json()]).toEqual([200, { ok: true }])
    expect(onDisk()).not.toContain('about')
    // One nothing's kept for is nothing to do.
    expect((await ask('DELETE', '/murmur/said?agent=ada&chat=never')).status).toBe(200)
  })

  it('reports a failed deletion on disk and retries the same removal', async () => {
    await start()
    await lines()
    const drop = (chat: string) => ask('DELETE', `/murmur/said?agent=default&chat=${chat}`)
    expect((await drop('c1')).status).toBe(200)
    const folder = join(dir, 'said')
    renameSync(folder, folder + '-saved')
    writeFileSync(folder, 'unavailable')
    const failed = await drop('c2')
    rmSync(folder)
    renameSync(folder + '-saved', folder)
    expect(failed.status).toBe(500)
    expect(onDisk()).toContain('about c2')
    expect((await drop('c2')).status).toBe(200)
    expect(onDisk()).not.toContain('about c2')
    expect(onDisk()).toContain('about c3')
  })

  it('answers a request that arrives as it stops with what’s kept, and neither looks nor writes again', async () => {
    await start()
    expect(Object.keys((await lines()).said)).toEqual(['c3', 'c2', 'c1'])
    // On its way out (app.ts stops it as the server closes), with a request still to be answered.
    stopSaid()
    const [asked, written] = [fake.state.lists.length, onDisk()]
    expect(written).toContain('about c1')
    rmSync(join(dir, 'said'), { recursive: true })
    fake.state.rows.c3.push(you('more?'), agent('newer'))
    fake.state.chats[0] = { id: 'c3', last_active: 40, message_count: 4 }
    await new Promise((done) => setTimeout(done, 20))
    const late = await lines()
    expect(late.reading).toBe(false)
    expect(Object.keys(late.said)).toEqual(['c3', 'c2', 'c1'])
    expect(late.said.c3.text).toBe('about c3')
    expect((await ask('DELETE', '/murmur/said?agent=default&chat=c2')).status).toBe(500)
    // Long enough for a look and for what it found to be written, had either begun.
    await new Promise((done) => setTimeout(done, 600))
    expect(fake.state.lists).toHaveLength(asked)
    expect(existsSync(join(dir, 'said'))).toBe(false)
  })

  it('turns away what isn’t the app asking, or isn’t asking for this', async () => {
    await start()
    await lines()
    // Another site's page, in the browser of someone signed in here.
    const across = await ask('DELETE', '/murmur/said?agent=default', 'https://elsewhere.example')
    expect([across.status, await across.json()]).toEqual([403, { error: 'cross_origin' }])
    for (const method of ['POST', 'PUT', 'PATCH']) {
      const res = await ask(method, '/murmur/said?agent=default&chat=c1')
      expect([method, res.status, await res.json()]).toEqual([method, 405, { error: 'method_not_allowed' }])
    }
    for (const query of ['', 'agent=', 'agent=..%2Fetc', 'agent=default&chat=', 'agent=default&chat=a%2Fb', 'agent=default&chat=a%20b', `agent=default&chat=${'x'.repeat(201)}`]) {
      const res = await ask('DELETE', `/murmur/said?${query}`)
      expect([query, res.status, await res.json()]).toEqual([query, 400, { error: 'bad_request' }])
    }
    // Nothing was dropped for any of it.
    expect(Object.keys((await lines()).said)).toEqual(['c3', 'c2', 'c1'])
  })

  it('is asked and told only by someone signed in, where Murmur has a password', async () => {
    await start({ MURMUR_PASSWORD: 'a password for the test' })
    for (const method of ['GET', 'DELETE']) {
      const res = await ask(method, '/murmur/said?agent=default')
      expect([method, res.status, await res.json()]).toEqual([method, 401, { error: 'signed_out' }])
    }
    expect(fake.state.lists).toEqual([])
  })
})

it.each([false, true])('keeps healthy older lines when one transcript times out (cached: %s)', async cached => {
  const { state, said } = setup()
  state.chats = Array.from({ length: 2 * LISTED }, (_, i) => ({ id: 'c' + i, last_active: 500 - i, message_count: 2 }))
  for (const { id } of state.chats.slice(LISTED)) state.rows[id] = [you('Question'), agent('Earlier answer')]
  const read = () => said.older('h1', 'default', LISTED)
  const before = cached ? (await read())!.said.c100 : undefined
  state.chats[100].transcript_revision = 1
  state.chats[101].transcript_revision = 1
  state.rows.c101 = [you('When?'), agent('Tuesday')]
  state.silent.add('c100')
  const partial = await read()
  expect(partial?.said.c101.text).toBe('Tuesday')
  expect(Object.keys(partial!.said)).toHaveLength(cached ? 100 : 99)
  expect(partial?.said.c100).toEqual(before)
  expect(partial).toMatchObject({ reading: true, unavailable: ['c100'] })

  state.read.length = 0
  state.chats.pop()
  const retry = await read()
  expect(retry?.said.c199).toBeUndefined()
  expect(retry?.said.c101.text).toBe('Tuesday')
  expect(state.read).toEqual([`c100:${TAIL[0]}@0`])
  state.silent.clear()
  state.rows.c100 = [you('Question'), agent('New answer')]
  expect(await read()).toMatchObject({ reading: false, said: { c100: { text: 'New answer' } } })
})

it('a malformed array entry is not a confirmed removal', async () => {
  const { state, said, again } = setup()
  state.chats = [{ id: 'c', last_active: 200, message_count: 2 }]
  state.rows.c = [you('q'), agent('known answer')]
  expect((await said.answer('h1', 'default')).said.c.text).toBe('known answer')
  state.chats = [{ last_active: 200, message_count: 2 } as never]
  const result = await again('h1', WHOLE_MS + 1)
  expect(result.said.c?.text).toBe('known answer')
})

it('asks again soon when another look took the last place in the queue', async () => {
  vi.useFakeTimers()
  try {
    const { state, said } = setup()
    state.slow = 10
    const asks = Array.from({ length: 35 }, (_, i) => said.answer('h1', 'agent' + i))
    await vi.advanceTimersByTimeAsync(2000)
    const answers = await Promise.all(asks)
    expect(answers.map((answer, i) => answer.reading ? i : -1).filter(i => i >= 0)).toEqual([2])
    const poll = said.answer('h1', 'agent2', true)
    await vi.advanceTimersByTimeAsync(100)
    expect((await poll).reading).toBe(false)
    expect(state.peeks).toBe(35)
  } finally {
    vi.useRealTimers()
  }
})
