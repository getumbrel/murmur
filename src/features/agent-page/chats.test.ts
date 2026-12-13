import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { agentsKey, toSummary } from '@/state/agents'
import * as status from '@/state/status'
import { dayOf } from '@/features/home/days'
import { useAgentChatList } from './chats'

vi.mock('@/lib/transitions', () => ({ replaceGone: vi.fn() }))

const client = new QueryClient()
const list = ['chats', 'default']
const activity = [...list, 'activity']

function read<T>(use: () => T) {
  let result!: T
  function Probe() {
    result = use()
    return null
  }
  renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Probe)))
  return result
}

afterEach(() => {
  client.clear()
  vi.restoreAllMocks()
})

it('shelves the sixtieth chat by its last activity when the second list misses it', () => {
  vi.spyOn(status, 'useChatActivities').mockReturnValue({})
  const now = new Date(2026, 10, 12, 12).getTime()
  const old = now - 30 * 86400_000
  const rows = Array.from({ length: 60 }, (_, i) => toSummary({ id: String(i), started_at: old / 1000, last_active: now / 1000 }))
  client.setQueryData(agentsKey, [{ id: 'default' }])
  client.setQueryData(list, rows)
  const shelf = () => dayOf(read(() => useAgentChatList('default', { results: false })).data!.find((c) => c.id === '59')!.at, now)
  expect(shelf()).toBe('today')
  const at = Object.fromEntries(rows.slice(0, 59).map((row) => [row.id, now]))
  client.setQueryData(activity, { at, pinned: [], filing: true })
  expect(shelf()).toBe('today')
  client.setQueryData(list, [toSummary({ id: '59', started_at: old / 1000 })])
  expect(shelf()).toBe('earlier')
  client.setQueryData(activity, { at: { '59': now }, pinned: [], filing: true })
  expect(shelf()).toBe('today')
})
