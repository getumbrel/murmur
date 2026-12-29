import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMade, FILES_MS, FIRST_MS, LOOK_MS, type MadeHermes } from './made.ts'
import type { MadeRow } from '../shared/made.ts'

// A Hermes as made.ts meets it: its chats listed a page at a time, each chat's
// transcript, a HEAD for whether a file's still there, and the socket's
// session.list for the messaging apps' hidden chat.

type ChatRow = { id: string; title?: string; source?: string; last_active?: number; message_count?: number }

const you = (content: string): MadeRow => ({ role: 'user', content, timestamp: 1 })
const handed = (path: string, timestamp: number): MadeRow => ({
  role: 'assistant',
  content: `MEDIA:${path}`,
  timestamp,
})

function fakeHermes() {
  const state = {
    /** Newest first, as Hermes lists them. */
    chats: [] as ChatRow[],
    rows: {} as Record<string, MadeRow[]>,
    /** Files Hermes says aren't there. */
    gone: new Set<string>(),
    /** Files Hermes doesn't answer for. */
    silent: new Set<string>(),
    /** What Hermes answers for a file, when it's neither there (200) nor not found (404). */
    answers: {} as Record<string, number>,
    /** The listing stops answering from this page on. */
    listFailsAt: Infinity,
    bot: undefined as ChatRow | undefined,
    /** Transcript pages Hermes doesn't answer for, as `chat@offset`. */
    failing: new Set<string>(),
    read: [] as string[],
    looked: [] as string[],
    slow: 0,
    /** How long each answer takes, on the clock Murmur's server goes by. */
    takes: 0,
  }
  const hermes = {
    read: async (path: string) => {
      if (state.slow) await new Promise((done) => setTimeout(done, state.slow))
      clock += state.takes
      const url = new URL(path, 'http://hermes')
      const offset = Number(url.searchParams.get('offset'))
      const limit = Number(url.searchParams.get('limit'))
      if (url.pathname === '/api/sessions') {
        if (offset / limit >= state.listFailsAt) return null
        return { sessions: state.chats.slice(offset, offset + limit) }
      }
      const chat = /^\/api\/sessions\/([^/]+)\/messages$/.exec(url.pathname)?.[1]
      if (!chat) return null
      const id = decodeURIComponent(chat)
      state.read.push(id)
      if (state.failing.has(`${id}@${offset}`)) return null
      const rows = state.rows[id] ?? []
      // The newest page first, each in reading order; or from the start.
      const latest = url.searchParams.get('order') === 'latest'
      const end = Math.max(0, rows.length - offset)
      return { messages: latest ? rows.slice(Math.max(0, end - limit), end) : rows.slice(offset, offset + limit) }
    },
    send: async (method: string, path: string) => {
      const file = new URL(path, 'http://hermes').searchParams.get('path')!
      expect(method).toBe('HEAD')
      state.looked.push(file)
      if (state.silent.has(file)) throw new Error('timed out')
      return { status: state.answers[file] ?? (state.gone.has(file) ? 404 : 200), body: null }
    },
    peek: async () => [{ sessions: state.bot ? [state.bot] : [] }],
  } as unknown as MadeHermes
  return { state, hermes }
}

let dir: string
let clock: number
const started: ReturnType<typeof createMade>[] = []
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'made-'))
  clock = 1_000_000
})
afterEach(() => {
  // What waits to be written goes with its own test's folder, not into the next one's.
  for (const made of started.splice(0)) made.flush()
  rmSync(dir, { recursive: true, force: true })
})

function setup() {
  const { state, hermes } = fakeHermes()
  const made = createMade({ hermes: () => hermes, file: (id) => join(dir, 'made', `${id}.json`), now: () => clock })
  started.push(made)
  /** Asked again once a look's due, and that look done. */
  const again = async () => {
    clock += LOOK_MS
    expect((await made.answer('h1', 'default')).reading).toBe(true)
    await made.refresh('h1', 'default')
    return made.list('h1', 'default')
  }
  return { state, made, again }
}

describe('what an agent made', () => {
  it('is what its chats handed over, newest first', async () => {
    const { state, made } = setup()
    state.chats = [
      { id: 'c2', title: 'Tide times page', last_active: 20 },
      { id: 'c1', title: 'Sunset painting', last_active: 10 },
    ]
    state.rows.c1 = [you('Paint me a sunset'), handed('/opt/data/sunset.png', 10)]
    state.rows.c2 = [you('Tide times, as a page'), handed('/opt/data/tides.html', 20)]
    const answer = await made.answer('h1', 'default')
    expect(answer.reading).toBe(false)
    expect(answer.made.map((m) => [m.path, m.asked, m.title])).toEqual([
      ['/opt/data/tides.html', 'Tide times, as a page', 'Tide times page'],
      ['/opt/data/sunset.png', 'Paint me a sunset', 'Sunset painting'],
    ])
  })

  it('reads a chat again only once it’s changed, and no more often than every few seconds', async () => {
    const { state, made, again } = setup()
    state.chats = [
      { id: 'c2', last_active: 20 },
      { id: 'c1', last_active: 10 },
    ]
    state.rows.c1 = [you('a'), handed('/opt/data/a.png', 10)]
    state.rows.c2 = [you('b'), handed('/opt/data/b.png', 20)]
    await made.answer('h1', 'default')
    expect(state.read.sort()).toEqual(['c1', 'c2'])

    state.read = []
    state.rows.c2.push(you('another'), handed('/opt/data/c.png', 30))
    state.chats[0].last_active = 30
    // Asked again at once: what's known, without looking.
    expect((await made.answer('h1', 'default')).made).toHaveLength(2)
    expect(state.read).toEqual([])
    expect((await again()).made.map((m) => m.path)).toEqual(['/opt/data/c.png', '/opt/data/b.png', '/opt/data/a.png'])
    expect(state.read).toEqual(['c2'])
  })

  it('goes with a chat that’s deleted, unless Hermes’s list was cut short', async () => {
    const { state, made, again } = setup()
    // A hundred chats fill the first page; the one that made something is on the second.
    state.chats = [
      ...Array.from({ length: 100 }, (_, i) => ({ id: `quiet${i}`, last_active: 100 + i })),
      { id: 'c1', last_active: 10 },
    ]
    state.rows.c1 = [you('a'), handed('/opt/data/a.png', 10)]
    expect((await made.answer('h1', 'default')).made).toHaveLength(1)

    state.listFailsAt = 1
    expect((await again()).made).toHaveLength(1)
    state.listFailsAt = Infinity
    state.chats = state.chats.filter((c) => c.id !== 'c1')
    expect((await again()).made).toEqual([])
  })

  it('is one thing for a file handed over in more than one chat, where it was last', async () => {
    const { state, made } = setup()
    state.chats = [
      { id: 'c2', title: 'Report, again', last_active: 20 },
      { id: 'c1', title: 'Report', last_active: 10 },
    ]
    state.rows.c1 = [you('Write the report'), handed('/opt/data/report.md', 10)]
    state.rows.c2 = [you('Update the report'), handed('/opt/data/report.md', 20)]
    expect((await made.answer('h1', 'default')).made.map((m) => [m.path, m.chat])).toEqual([
      ['/opt/data/report.md', 'c2'],
    ])
  })

  it('reads the newest of a very long chat, and a chat it couldn’t read all of again', async () => {
    const { state, made, again } = setup()
    state.chats = [{ id: 'c1', last_active: 10 }]
    const filler = Array.from(
      { length: 10_200 },
      (_, i): MadeRow => ({ role: 'assistant', content: 'ok', timestamp: 2 + i }),
    )
    state.rows.c1 = [
      you('a'),
      handed('/opt/data/first.png', 1),
      ...filler,
      you('b'),
      handed('/opt/data/last.png', 20_000),
    ]
    expect((await made.answer('h1', 'default')).made.map((m) => [m.path, m.asked])).toEqual([
      ['/opt/data/last.png', 'b'],
    ])

    // Hermes stops answering partway through it: what was found stays until it's read whole.
    state.rows.c1.push(you('c'), handed('/opt/data/newer.png', 30_000))
    state.chats[0].last_active = 30
    state.failing.add('c1@500')
    expect((await again()).made.map((m) => m.path)).toEqual(['/opt/data/last.png'])
    state.failing.clear()
    expect((await again()).made.map((m) => m.path)).toEqual(['/opt/data/newer.png', '/opt/data/last.png'])
  })

  it('leaves out what a reply taken back had handed over by the time Hermes summarized the chat', async () => {
    const { state, made } = setup()
    state.chats = [{ id: 'c1', last_active: 10 }]
    const step = { ...handed('/opt/data/draft.png', 3), tool_calls: [{}], active: false, compacted: true }
    state.rows.c1 = [you('a'), { ...handed('/opt/data/a.png', 2), finish_reason: 'stop' }, step]
    expect((await made.answer('h1', 'default')).made.map((m) => m.path)).toEqual(['/opt/data/a.png'])
  })

  it('leaves out a file that isn’t on the host, and drops one that’s been cleared away within the hour', async () => {
    const { state, made, again } = setup()
    state.chats = [{ id: 'c1', last_active: 10 }]
    state.rows.c1 = [you('two'), handed('/opt/data/kept.png', 10), handed('/opt/data/never.png', 11)]
    state.gone.add('/opt/data/never.png')
    expect((await made.answer('h1', 'default')).made.map((m) => m.path)).toEqual(['/opt/data/kept.png'])

    state.gone.add('/opt/data/kept.png')
    expect((await again()).made).toHaveLength(1)
    clock += FILES_MS
    expect((await again()).made).toEqual([])
  })

  it('drops a file deleted from a machine its agent works on over SSH, which Hermes says isn’t a file', async () => {
    // Hermes answers 400 "Only regular files can be read" for it while its folder's still there.
    const { state, made, again } = setup()
    state.chats = [{ id: 'c1', last_active: 10 }]
    state.rows.c1 = [you('two'), handed('/home/me/out/kept.md', 10), handed('/home/me/out/never.md', 11)]
    state.answers['/home/me/out/never.md'] = 400
    expect((await made.answer('h1', 'default')).made.map((m) => m.path)).toEqual(['/home/me/out/kept.md'])

    state.answers['/home/me/out/kept.md'] = 400
    clock += FILES_MS
    expect((await again()).made).toEqual([])
  })

  it('takes a Hermes that didn’t answer for a file as no answer, not as the file gone', async () => {
    const { state, made } = setup()
    state.chats = [{ id: 'c1', last_active: 10 }]
    state.rows.c1 = [you('a'), handed('/opt/data/a.png', 10)]
    state.silent.add('/opt/data/a.png')
    expect((await made.answer('h1', 'default')).made).toHaveLength(1)
  })

  it('keeps a file through a refused sign-in or a machine that’s down, which say nothing about the file', async () => {
    const { state, made, again } = setup()
    state.chats = [{ id: 'c1', last_active: 10 }]
    const answers = [401, 403, 409, 429, 500, 502, 503]
    const files = answers.map((status) => `/home/me/out/${status}.md`)
    state.rows.c1 = [you('all'), ...files.map((f, i) => handed(f, 10 + i))]
    expect((await made.answer('h1', 'default')).made).toHaveLength(files.length)

    answers.forEach((status, i) => (state.answers[files[i]] = status))
    clock += FILES_MS
    expect((await again()).made).toHaveLength(files.length)
  })

  it('counts a routine’s runs and the messaging apps’ chat, but not a group’s plumbing', async () => {
    const { state, made } = setup()
    state.chats = [
      { id: 'g1', title: 'Group: Trip planning', last_active: 40 },
      { id: 'run1', title: 'Morning chart · Dec 2 07:00', source: 'cron', last_active: 30 },
    ]
    state.bot = { id: 'bot', title: 'Bot Chat', last_active: 20, message_count: 2 }
    state.rows.g1 = [you('a'), handed('/opt/data/group.png', 40)]
    state.rows.run1 = [you('Run the chart'), handed('/opt/data/chart.png', 30)]
    state.rows.bot = [you('Send me the menu'), handed('/opt/data/menu.pdf', 20)]
    const { made: things } = await made.answer('h1', 'default')
    expect(things.map((m) => [m.path, m.routine ?? false])).toEqual([
      ['/opt/data/chart.png', true],
      ['/opt/data/menu.pdf', false],
    ])
  })

  it('waits a few seconds from the end of a slow look before looking again', async () => {
    const { state, made } = setup()
    state.chats = [{ id: 'c1', last_active: 10 }]
    state.rows.c1 = [you('a'), handed('/opt/data/a.png', 10)]
    state.takes = LOOK_MS
    await made.answer('h1', 'default')
    state.read = []
    // Asked again as it ends, as the app does while it's reading.
    expect(await made.answer('h1', 'default')).toEqual({ made: [expect.anything()], reading: false })
    expect(state.read).toEqual([])
  })

  it('is any agent’s, whatever it’s called', async () => {
    const { state, made } = setup()
    state.chats = [{ id: 'c1', last_active: 10 }]
    state.rows.c1 = [you('a'), handed('/opt/data/a.png', 10)]
    for (const agent of ['constructor', '__proto__', 'toString'])
      expect((await made.answer('h1', agent)).made.map((m) => m.path)).toEqual(['/opt/data/a.png'])
  })

  it('answers within a moment the first time, and says it’s still reading', async () => {
    vi.useFakeTimers()
    try {
      const { state, made } = setup()
      state.slow = 5000
      state.chats = [{ id: 'c1', last_active: 10 }]
      state.rows.c1 = [you('a'), handed('/opt/data/a.png', 10)]
      const first = made.answer('h1', 'default')
      await vi.advanceTimersByTimeAsync(FIRST_MS)
      expect(await first).toEqual({ made: [], reading: true })
      // An agent it's looked at before answers at once.
      await expect(made.answer('h1', 'default')).resolves.toEqual({ made: [], reading: true })
      await vi.advanceTimersByTimeAsync(20_000)
      expect(made.list('h1', 'default')).toEqual({
        made: [expect.objectContaining({ path: '/opt/data/a.png' })],
        reading: false,
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('is kept between restarts, readable only by Murmur, and goes with its Hermes', async () => {
    const { state, made } = setup()
    state.chats = [{ id: 'c1', last_active: 10 }]
    state.rows.c1 = [you('a'), handed('/opt/data/a.png', 10)]
    await made.answer('h1', 'default')
    made.flush()
    const file = join(dir, 'made', 'h1.json')
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)

    const later = createMade({ hermes: () => null, file: (id) => join(dir, 'made', `${id}.json`), now: () => clock })
    expect(later.list('h1', 'default').made.map((m) => m.path)).toEqual(['/opt/data/a.png'])
    later.forget('h1')
    expect(existsSync(file)).toBe(false)
    expect(later.list('h1', 'default').made).toEqual([])
  })

  it('isn’t written back for a Hermes removed while it was being looked at', async () => {
    vi.useFakeTimers()
    try {
      const { state, made } = setup()
      state.slow = 5000
      state.chats = [{ id: 'c1', last_active: 10 }]
      state.rows.c1 = [you('a'), handed('/opt/data/a.png', 10)]
      const first = made.answer('h1', 'default')
      await vi.advanceTimersByTimeAsync(FIRST_MS)
      await first
      made.forget('h1')
      expect(made.list('h1', 'default').reading).toBe(false)
      await vi.advanceTimersByTimeAsync(20_000)
      made.flush()
      expect(existsSync(join(dir, 'made', 'h1.json'))).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

it('shares three readers among all the agents on each Hermes', async () => {
  const peak = [0, 0]
  const active = [0, 0]
  const order: string[] = []
  const servers = peak.map((_, i) => ({
    ...fakeHermes().hermes,
    read: async <T,>(path: string) => {
      peak[i] = Math.max(peak[i], ++active[i])
      await Promise.resolve()
      active[i]--
      if (path.includes('/messages')) {
        if (!i) order.push(new URL(path, 'http://test').searchParams.get('profile')!)
        return { messages: [] } as T
      }
      return { sessions: Array.from({ length: 9 }, (_, n) => ({ id: 'c' + n, last_active: 1 })) } as T
    },
  }))
  const made = createMade({ hermes: id => servers[Number(id)], file: id => join(dir, id) })
  await Promise.all(['0', '1'].flatMap(id => ['atlas', 'ada', 'sky', 'maple'].map(name => made.refresh(id, name))))
  expect(peak).toEqual([3, 3])
  expect(order).toHaveLength(36)
  expect(order.indexOf('ada')).toBeLessThan(order.lastIndexOf('atlas'))
  made.flush()
})
