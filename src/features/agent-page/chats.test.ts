import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '@/hermes/rest'
import { agentsKey, toSummary } from '@/state/agents'
import * as status from '@/state/status'
import { dayOf } from '@/features/home/days'
import { useAgentChatList, useChatActions, type AgentChat } from './chats'

vi.mock('@/lib/transitions', () => ({ replaceGone: vi.fn() }))

const client = new QueryClient()
const list = ['chats', 'default']
const activity = [...list, 'activity']
const chat = (id: string): AgentChat => ({ ...toSummary({ id, title: id, message_count: 2 }), at: 1000 })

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

it.each([true, false])('a failed pin leaves the other pin and rename alone (fails last: %s)', async (late) => {
  const a = chat('pinA')
  const b = chat('pinB')
  const pages = ['home-pages', null, null]
  const sessions = [a, b].map(c => ({ ...c, profile: 'default', pinned: false }))
  client.setQueryData(pages, { parts: [{ page: { sessions } }] })
  client.setQueryData(list, [a, b])
  client.setQueryData(activity, { at: {}, pinned: [], filing: true })
  vi.spyOn(api, 'get').mockResolvedValue({ runtime_revision: 3 })
  let fail!: () => void
  const slow = new Promise<void>((_, reject) => (fail = () => reject(new Error('busy'))))
  vi.spyOn(api, 'patch').mockImplementation(async (path) => path.endsWith('pinA') ? slow : undefined)
  const actions = read(() => useChatActions('default'))
  const first = actions.pin(a)
  const second = actions.pin(b)
  await vi.waitFor(() => expect(client.getQueryData(pages)).toMatchObject({
    parts: [{ page: { sessions: [{ pinned: true }, { pinned: true }] } }],
  }))
  if (late) {
    await second
    await actions.rename(b, 'New title')
  }
  fail()
  await Promise.all([first, second])
  expect(client.getQueryData(pages)).toMatchObject({
    parts: [{ page: { sessions: [{ pinned: false }, { pinned: true, title: late ? 'New title' : b.title }] } }],
  })
  expect(client.getQueryData(activity)).toMatchObject({ pinned: [{ id: b.id, title: late ? 'New title' : b.title }] })
  expect(client.getQueryData<AgentChat[]>(list)?.[1].title).toBe(late ? 'New title' : b.title)
})

it('keeps undoing an archive behind the archive itself', async () => {
  const a = chat('back')
  client.setQueryData(list, [a])
  vi.spyOn(api, 'get').mockResolvedValue({ runtime_revision: 3 })
  let finish!: () => void
  const slow = new Promise<void>((resolve) => (finish = resolve))
  const patch = vi.spyOn(api, 'patch').mockImplementationOnce(async () => slow).mockResolvedValue(undefined)
  const actions = read(() => useChatActions('default'))
  const archived = actions.archive(a)
  const back = actions.unarchive(a)
  await vi.waitFor(() => expect(patch).toHaveBeenCalledTimes(1))
  expect(client.getQueryData(list)).toEqual([])
  finish()
  await Promise.all([archived, back])
  expect(patch).toHaveBeenCalledTimes(2)
  expect(client.getQueryData(list)).toMatchObject([{ id: a.id }])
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

it('lets a chat use earlier rows without keeping the history reader active', () => {
  vi.spyOn(status, 'useChatActivities').mockReturnValue({})
  const rows = Array.from({ length: 60 }, (_, i) => chat(String(i)))
  client.setQueryData(agentsKey, [{ id: 'default' }])
  client.setQueryData(list, rows)
  const key = [...list, 'older']
  client.setQueryData(key, { pages: [{ sessions: [{ id: 'older', message_count: 2 }] }], pageParams: [60] })
  const listed = read(() => useAgentChatList('default', { results: false, browsing: false }))
  expect(listed.data?.some(c => c.id === 'older')).toBe(true)
  const earlier = () => client.getQueryCache().find({ queryKey: key })?.options
  expect(earlier()).toMatchObject({ enabled: false })
  read(() => useAgentChatList('default', { results: false }))
  expect(earlier()).toMatchObject({ enabled: true })
})

it.each(['rename', 'archive'] as const)('leaves a replacement alone during %s and its Undo', async (action) => {
  const { applyServers } = await import('@/state/connection')
  const replace = (url: string) =>
    applyServers({ active: 'env', connections: [{ id: 'env', url }] } as import('@/state/connection').HermesList, client)
  replace('http://first')
  const row = chat('same')
  client.setQueryData(list, [row])
  vi.spyOn(api, 'get').mockResolvedValue({ runtime_revision: 3 })
  let finish!: () => void
  const slow = new Promise<void>(resolve => (finish = resolve))
  const patch = vi.spyOn(api, 'patch').mockImplementationOnce(async () => slow).mockResolvedValue(undefined)
  const actions = read(() => useChatActions('default'))
  const first = action === 'rename' ? actions.rename(row, 'Private') : actions.archive(row)
  await vi.waitFor(() => expect(patch).toHaveBeenCalledTimes(1))
  const undo = action === 'archive' && actions.unarchive(row)
  replace('http://second')
  client.setQueryData(list, [{ ...row, title: 'New' }])
  finish()
  await Promise.all([first, undo])
  expect(patch).toHaveBeenCalledTimes(1)
  expect(client.getQueryData(list)).toMatchObject([{ title: 'New' }])
})
