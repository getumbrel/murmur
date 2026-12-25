import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { AllChats } from './all-chats'
import { agentsKey, toSummary } from '@/state/agents'
import { saidKey } from '@/state/said'
import { api, HermesError } from '@/hermes/rest'
import { directChats } from './feed'
import { fetchRoutineRuns, routineRunsKey, type RoutineNews } from '@/state/routines'

vi.mock('@/lib/transitions', () => ({}))
vi.mock('@/state/connection', () => ({ useServers: () => [], useHermesIds: () => [] }))
vi.mock('wouter', () => ({ Link: 'a' }))
vi.mock('./groups', () => ({ useGroupRows: () => [] }))
vi.mock('./time', () => ({ clockTime: () => '4:00' }))
vi.mock('@/lib/use-clock', () => ({ useClock: () => '4:00' }))
vi.mock('@/state/reach', () => ({ useAwayOn: () => false, usePastBlip: () => false }))
vi.mock('@/features/connection/unreachable', () => ({ useUnreachable: () => undefined }))
vi.mock('@/features/connection/tag', () => ({ useServerTags: () => () => undefined }))
vi.mock('@/ui/buddy', () => ({ Buddy: ({ still }: { still?: boolean }) => <span data-still={still || undefined} /> }))
vi.mock('@/state/status', async original => ({
  ...await original<typeof import('@/state/status')>(),
  useChatActivities: () => ({ question: 'waiting', work: 'working' }),
  useAgentStatus: () => ({ chatId: 'work', activity: 'Looking up trains' }),
  useNeedsYou: () => [
    { agentId: 'other~scout', chatId: 'question', text: 'Which flight?' },
    { agentId: 'scout', chatId: 'question', text: 'Which day?' },
  ],
  // Something came in, in a chat that was never opened here.
  useChatUnread: (id: string, _at: number, _agent: string, looked: boolean) => id === 'answer' && !looked,
}))
vi.mock('@/state/said', async original => ({
  ...await original<typeof import('@/state/said')>(),
  useChatSaid: () => undefined,
}))

const actions = { renameGroup: () => {}, removeGroupChat: () => {} }

it.each([false, true])('keeps the marks on the rows and moves a main reply ahead of a routine (compact %s)', compact => {
  const client = new QueryClient()
  const agent = 'scout'
  const now = Date.now()
  client.setQueryData(agentsKey, [{ id: agent, name: 'Scout', hue: 24, mainChatId: 'main', mainChatAt: now - 3000 }])
  const row = (id: string, at: number) => ({ ...toSummary({ id, title: id }), at, agent })
  client.setQueryData(['chats', agent, 'home'], [
    { ...row('question', now - 7000), pinned: true },
    { ...row('work', now - 6000), pinned: true },
    { ...row('watch', now - 2000), title: 'Rain check', preview: 'Rain by six', routine: true, result: true },
    { ...row('answer', now - 1000), pinned: true, reported: true },
  ])
  client.setQueryData(routineRunsKey(agent), [])
  const render = () => renderToStaticMarkup(<QueryClientProvider client={client}>
    <AllChats actions={actions} compact={compact}>{null}</AllChats>
  </QueryClientProvider>)
  const before = render()
  expect(before).toContain('Main chat')
  expect(before.match(/aria-label="Pinned"/g)).toHaveLength(3)
  expect(before).toContain('aria-label="Needs you"')
  expect(before).toContain('Which day?')
  expect(before).not.toContain('Which flight?')
  expect(before).toContain('text-shimmer')
  expect(before).toContain('Looking up trains')
  expect(before).toContain('aria-label="New messages"')
  expect(before).toContain('aria-label="Routine"')
  expect(before).toContain('Rain by six')
  expect(before.indexOf('Rain check')).toBeLessThan(before.indexOf('Main chat'))
  client.setQueryData(saidKey(agent), { said: { main: { text: 'Hello', by: 'agent', at: now } } })
  const after = render()
  expect(after.indexOf('Main chat')).toBeLessThan(after.indexOf('Rain check'))
  client.clear()
})

it('says at once that Hermes won’t give a list, and gives one that got lost on its way a moment', () => {
  const says = (status: number) => {
    const client = new QueryClient()
    client.setQueryData(agentsKey, [{ id: 'scout', name: 'Scout', hue: 24 }])
    client.setQueryData(['home-pages', null, null], { parts: [] })
    client.getQueryCache().find({ queryKey: ['home-pages', null, null] })!.setState({ status: 'error', error: new HermesError(status, '') })
    return renderToStaticMarkup(<QueryClientProvider client={client}>
      <AllChats actions={actions} compact>{null}</AllChats>
    </QueryClientProvider>).includes('Can’t reach all your chats right now.')
  }
  expect([403, 500, 0, 502].filter(says)).toEqual([403, 500])
})

it('refreshes the individual pages after a short aggregate instead of starting over at page one', () => {
  const client = new QueryClient()
  const combined = ['home-pages', null, null]
  const individual = ['home-pages', null, 'scout']
  client.setQueryData(agentsKey, [{ id: 'scout', name: 'Scout', hue: 24 }])
  client.setQueryData(combined, { parts: [], individual: true })
  client.setQueryData(individual, { parts: [{ server: null, owner: 'scout', offset: 60,
    page: { sessions: [{ id: 'older', profile: 'scout', title: 'Older chat', message_count: 2 }] },
  }] })
  const html = renderToStaticMarkup(<QueryClientProvider client={client}>
    <AllChats actions={actions} compact>{null}</AllChats>
  </QueryClientProvider>)
  expect(html).toContain('Older chat')
  const active = (queryKey: unknown[]) => client.getQueryCache().find({ queryKey })?.options
  expect(active(combined)).toMatchObject({ enabled: false })
  expect(active(individual)).toMatchObject({ enabled: true })
  client.clear()
})

it.each([false, true])('shows the latest finding once with its clock, pinned or unpinned (compact %s)', async compact => {
  const client = new QueryClient()
  const agent = { id: 'scout', name: 'Scout', isDefault: false, role: '', hue: 23 }
  const id = 'cron_abc123456789_20261213_120000'
  const get = vi.spyOn(api, 'get')
  try {
    client.setQueryData(agentsKey, [agent])
    client.setQueryData(routineRunsKey(agent.id), [])
    for (const pinned of [true, false]) {
      get.mockResolvedValueOnce({ sessions: [{ id, pinned, cron_job_id: 'abc123456789', last_active: 15, end_reason: 'cron_complete' }] })
      const [stored] = await fetchRoutineRuns(agent.id)
      const run = { ...stored, routineName: 'Weather' }
      const routine = { name: 'Weather' } as RoutineNews['routine']
      const news = [{ routine, quiet: 0, more: false, latest: { run, text: 'Rain' } }]
      const rows = directChats([], [agent], new Map([[agent.id, { runs: [], news }]]))
      client.setQueryData(['chats', agent.id, 'home'], rows)
      const html = renderToStaticMarkup(<QueryClientProvider client={client}>
        <AllChats actions={actions} compact={compact}>{null}</AllChats>
      </QueryClientProvider>)
      expect(html.match(/aria-label="Routine"/g)).toHaveLength(1)
      expect(html.match(/href="\/chat\/scout\//g)).toHaveLength(1)
      expect(html.includes('aria-label="Pinned"')).toBe(pinned)
      expect(html.includes('>Pinned</h3>')).toBe(pinned)
    }
  } finally {
    get.mockRestore()
    client.clear()
  }
})

it('keeps the saved main pin until a page or the roster explicitly removes it', () => {
  const client = new QueryClient()
  const agent = { id: 'scout', name: 'Scout', isDefault: false, role: '', hue: 23, mainChatId: 'main', mainChatAt: 6000 }
  const row = { id: 'main', profile: agent.id, hidden: true, pinned: true, last_active: 6, message_count: 2 }
  const part = { server: null, offset: 0, page: { sessions: [row] } }
  client.setQueryData(agentsKey, [agent])
  client.setQueryData(['chats', agent.id, 'home'], directChats([part], [agent]))
  client.setQueryData(routineRunsKey(agent.id), [])
  const render = () => renderToStaticMarkup(<QueryClientProvider client={client}>
    <AllChats actions={actions} compact>{null}</AllChats>
  </QueryClientProvider>)
  expect(render()).toContain('aria-label="Pinned"')
  client.setQueryData(['home-pages', null, null], { parts: [] })
  expect(render()).toContain('aria-label="Pinned"')
  client.setQueryData(agentsKey, [{ ...agent, mainChatPinned: false }])
  expect(render()).not.toContain('aria-label="Pinned"')
  client.setQueryData(agentsKey, [{ ...agent, mainChatPinned: true }])
  client.setQueryData(['home-pages', null, null], { parts: [{ ...part, page: { sessions: [{ ...row, pinned: false }] } }] })
  expect(render()).not.toContain('aria-label="Pinned"')
  client.clear()
})

it('checks an extra pin against its own list when the roster has no newest chat', () => {
  const client = new QueryClient()
  const agent = { id: 'scout', name: 'Scout', hue: 24 }
  const pin = { id: 'answer', profile: 'scout', title: 'Tomatoes', message_count: 2, last_active: 1, pinned: true }
  const other = { ...pin, id: 'new', title: 'Carrots', last_active: 2, pinned: false }
  const full = Array.from({ length: 60 }, (_, i) => ({ ...other, id: String(i), profile: 'basil', last_active: 80 - i }))
  const page = { sessions: [...full, pin], total: 62 }
  client.setQueryData(agentsKey, [agent])
  client.setQueryData(['home-pages', null, null], { parts: [{ server: null, offset: 0, page }] })
  const render = () => renderToStaticMarkup(<QueryClientProvider client={client}>
    <AllChats actions={actions} compact>{null}</AllChats>
  </QueryClientProvider>)
  const mark = 'aria-label="New messages"'
  const individual = (first: typeof pin) => client.setQueryData(['home-pages', null, 'scout'], {
    parts: [{ server: null, owner: 'scout', offset: 0, page: { sessions: [first] } }],
  })
  expect(render()).toContain('Tomatoes')
  expect(render()).not.toContain(mark)
  individual(other)
  expect(render()).not.toContain(mark)
  expect(render()).not.toContain('Carrots')
  individual(pin)
  expect(render()).toContain(mark)
  client.clear()
})

it('keeps the whole list of links without mounting every face and pair of swipe buttons', () => {
  const client = new QueryClient()
  vi.stubGlobal('IntersectionObserver', class {})
  try {
    client.setQueryData(agentsKey, [{ id: 'scout', name: 'Scout', hue: 24 }])
    const rows = Array.from({ length: 100 }, (_, i) =>
      ({ ...toSummary({ id: 'book' + i, title: 'Book ' + i }), at: Date.now() - i, agent: 'scout' }))
    client.setQueryData(['chats', 'scout', 'home'], rows)
    const html = renderToStaticMarkup(<QueryClientProvider client={client}>
      <AllChats actions={actions} compact={false}>{null}</AllChats>
    </QueryClientProvider>)
    expect(html.match(/data-place=/g)).toHaveLength(100)
    expect(html.match(/data-still=/g)?.length).toBeGreaterThan(75)
    expect(html.match(/data-swipe-action=/g)?.length).toBeLessThan(50)
    expect(html).toContain('Book 99')
  } finally {
    client.clear()
    vi.unstubAllGlobals()
  }
})
