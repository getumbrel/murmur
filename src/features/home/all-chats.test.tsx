import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { AllChats } from './all-chats'
import { agentsKey, toSummary } from '@/state/agents'
import { saidKey } from '@/state/said'
import { routineRunsKey } from '@/state/routines'

vi.mock('@/lib/transitions', () => ({}))
vi.mock('@/state/connection', () => ({ useServers: () => [] }))
vi.mock('wouter', () => ({ Link: 'a' }))
vi.mock('./groups', () => ({ useGroupRows: () => [] }))
vi.mock('./time', () => ({ useTimeLabel: () => '4:00', shortTime: () => '4:00' }))
vi.mock('@/state/reach', () => ({ useAwayOn: () => false }))
vi.mock('@/features/connection/unreachable', () => ({ useUnreachable: () => undefined }))
vi.mock('@/features/connection/tag', () => ({ useServerTags: () => () => undefined }))
vi.mock('@/ui/buddy', () => ({ Buddy: () => null }))
vi.mock('@/state/status', async original => ({
  ...await original<typeof import('@/state/status')>(),
  useChatActivities: () => ({ question: 'waiting', work: 'working' }),
  useAgentStatus: () => ({ chatId: 'work', activity: 'Looking up trains' }),
  useNeedsYou: () => [{ chatId: 'question', text: 'Which day?' }],
  useChatUnread: (id: string) => id === 'answer',
}))
vi.mock('@/state/said', async original => ({
  ...await original<typeof import('@/state/said')>(),
  useChatSaid: () => undefined,
}))

it.each([false, true])('keeps the marks on the rows and moves a main reply ahead of a routine (compact %s)', compact => {
  const client = new QueryClient()
  const agent = 'scout'
  const now = Date.now()
  client.setQueryData(agentsKey, [{ id: agent, name: 'Scout', hue: 24, mainChatId: 'main', mainChatAt: now - 3000 }])
  const row = (id: string, at: number) => ({ ...toSummary({ id, title: id }), at, agent, filing: false })
  client.setQueryData(['chats', agent, 'home'], [
    { ...row('question', now - 7000), pinned: true },
    { ...row('work', now - 6000), pinned: true },
    { ...row('watch', now - 2000), title: 'Rain check', preview: 'Rain by six', routine: true, result: true },
    { ...row('answer', now - 1000), pinned: true, reported: true },
  ])
  client.setQueryData(routineRunsKey(agent), [])
  const render = () => renderToStaticMarkup(<QueryClientProvider client={client}>
    <AllChats compact={compact}>{null}</AllChats>
  </QueryClientProvider>)
  const before = render()
  expect(before).toContain('Main chat')
  expect(before.match(/aria-label="Pinned"/g)).toHaveLength(3)
  expect(before).toContain('aria-label="Needs you"')
  expect(before).toContain('Which day?')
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
    <AllChats compact>{null}</AllChats>
  </QueryClientProvider>)
  expect(html).toContain('Older chat')
  const active = (queryKey: unknown[]) => client.getQueryCache().find({ queryKey })?.options
  expect(active(combined)).toMatchObject({ enabled: false })
  expect(active(individual)).toMatchObject({ enabled: true })
  client.clear()
})
